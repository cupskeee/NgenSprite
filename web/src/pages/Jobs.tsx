import { useEffect } from 'react';
import { useApp } from '../lib/store';
import { JobLine } from '../components/common';

export function JobsPage() {
  const { rt, jobs, trackJob } = useApp();
  useEffect(() => {
    rt.listJobs(100).then((l) => l.forEach(trackJob)).catch(() => undefined);
  }, [rt, trackJob]);
  const list = Object.values(jobs).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return (
    <div className="panel">
      <h1>Jobs</h1>
      <p className="small muted">{rt.kind === 'native'
        ? 'The engine runs one inference worker per device and shares it between the studio, API, CLI and MCP clients, so jobs from all of them appear here.'
        : 'Jobs run in a background worker in this tab. Jobs that were running when the page closed are re-queued once.'}</p>
      {list.length === 0 && <p className="muted">No jobs yet.</p>}
      <div className="job-list">
        {list.map((j) => (
          <div key={j.id} className="job-row">
            <span className="mono small muted">{new Date(j.created_at).toLocaleTimeString()}</span>
            <JobLine job={j} onCancel={() => rt.cancelJob(j.id).then(trackJob)} />
          </div>
        ))}
      </div>
    </div>
  );
}
