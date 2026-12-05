# Benchmark 20261205T151638Z

App 0.1.0 / pipeline 1.0.0
Machine: Apple M4 Pro, 52 GB RAM, devices: mps, cpu

| Engine | Outputs | Technical pass | Median s/image | Peak memory |
|---|---|---|---|---|
| procedural | 28 | 1.0 | 0.002 | n/a |
| lilipixel-v1 | 20 | 1.0 | 11.256 | 3.63 GB |
| sd15-pixel | 28 | 1.0 | 15.067 | 8.45 GB |
| sdxl-pixel | 28 | 1.0 | 56.352 | 18.70 GB |
| flux2-klein-4b-pixel | 28 | 1.0 | 9.447 | 19.47 GB |

Artistic acceptance requires human review of the contact sheets (`sheet_<engine>.png`); record decisions in `report.json` (`artistic_acceptance`).
