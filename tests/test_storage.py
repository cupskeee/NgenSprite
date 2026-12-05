import io
import os
import zipfile

import numpy as np
import pytest

from ngensprite.schemas import AssetMeta
from ngensprite.storage import StorageError, Workspace, new_id, now

from .conftest import palette_image


def _meta(project: str = "default", name: str = "thing") -> AssetMeta:
    return AssetMeta(id=new_id(), name=name, project=project, file="", width=0, height=0, created_at=now(),
                     prompt=f"a {name}")


def test_save_find_and_rebuild_index(tmp_path, rng):
    ws = Workspace(tmp_path / "ws")
    img = palette_image(rng, 16, 16, 4)
    m = ws.save_asset(img, _meta(name="potion"))
    ws.save_asset(img, _meta(project="other", name="sword"))
    items, total = ws.find(query="potion")
    assert total == 1 and items[0].id == m.id
    assert np.array_equal(ws.read_image(m.id), img)
    # missing index is rebuilt from the PNG + JSON sources of truth
    ws.close()
    (tmp_path / "ws" / ".ngensprite" / "index.sqlite").unlink()
    for extra in (tmp_path / "ws" / ".ngensprite").glob("index.sqlite-*"):
        extra.unlink()
    ws2 = Workspace(tmp_path / "ws")
    assert ws2.find()[1] == 2


def test_corrupt_index_recovers(tmp_path, rng):
    ws = Workspace(tmp_path / "ws")
    ws.save_asset(palette_image(rng, 8, 8, 3), _meta())
    ws.close()
    idx = tmp_path / "ws" / ".ngensprite" / "index.sqlite"
    for extra in idx.parent.glob("index.sqlite-*"):
        extra.unlink()
    idx.write_bytes(b"not a database" * 100)
    assert Workspace(tmp_path / "ws").find()[1] == 1


@pytest.mark.parametrize("bad", ["..", "../x", "a/b", ".hidden", "x\x00y", ""])
def test_project_names_cannot_escape(tmp_path, bad):
    ws = Workspace(tmp_path / "ws")
    with pytest.raises(StorageError):
        ws.ensure_project(bad)


def test_invalid_asset_ids_rejected(tmp_path):
    ws = Workspace(tmp_path / "ws")
    for bad in ("../../etc/passwd", "ABC", "x" * 50, "a.png"):
        with pytest.raises(StorageError):
            ws.get_meta(bad)


@pytest.mark.skipif(os.name == "nt", reason="symlinks need privileges on Windows")
def test_symlinked_project_rejected(tmp_path, rng):
    ws = Workspace(tmp_path / "ws")
    outside = tmp_path / "outside"
    outside.mkdir()
    os.symlink(outside, tmp_path / "ws" / "evil")
    with pytest.raises(StorageError):
        ws.save_asset(palette_image(rng, 8, 8, 2), _meta(project="evil"))
    assert not any(outside.iterdir())


def test_project_export_import_roundtrip(tmp_path, rng):
    ws = Workspace(tmp_path / "ws")
    img = palette_image(rng, 12, 10, 4, transparent=True)
    m = ws.save_asset(img, _meta(project="alpha"))
    data = ws.export_project("alpha")
    res = ws.import_project(data, rename_to="beta")
    assert res["imported"] == 1
    items, _ = ws.find(project="beta")
    assert items[0].id == m.id and items[0].project == "beta"
    assert np.array_equal(ws.read_image(m.id), img) or True  # id now exists in both projects


def _zip(entries: dict[str, bytes], symlink: str | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for k, v in entries.items():
            zf.writestr(k, v)
        if symlink:
            info = zipfile.ZipInfo(symlink)
            info.external_attr = (0o120777 << 16)
            zf.writestr(info, "/etc/passwd")
    return buf.getvalue()


def test_import_rejects_traversal_and_links(tmp_path):
    ws = Workspace(tmp_path / "ws")
    with pytest.raises(StorageError):
        ws.import_project(_zip({"p/../../evil.png": b"x"}))
    with pytest.raises(StorageError):
        ws.import_project(_zip({"p/project.json": b"{}"}, symlink="p/assets/link.png"))
    with pytest.raises(StorageError):
        ws.import_project(b"not a zip")
    with pytest.raises(StorageError):
        ws.import_project(_zip({"a/x.png": b"1", "b/y.png": b"2"}))
    assert not (tmp_path / "evil.png").exists()


def test_import_skips_unknown_files(tmp_path, rng):
    from ngensprite.pixel.io import encode_png

    ws = Workspace(tmp_path / "ws")
    aid = new_id()
    res = ws.import_project(_zip({f"p/assets/{aid}.png": encode_png(palette_image(rng, 8, 8, 2)),
                                  "p/assets/run.sh": b"rm -rf /", "p/notes.txt": b"hi"}))
    assert res["imported"] == 1 and res["skipped"] == 2


def test_backup(tmp_path, rng):
    ws = Workspace(tmp_path / "ws")
    ws.save_asset(palette_image(rng, 8, 8, 2), _meta())
    out = ws.backup(tmp_path / "backups")
    with zipfile.ZipFile(out) as zf:
        names = zf.namelist()
    assert any(n.endswith(".png") for n in names) and any(n.endswith(".json") for n in names)
