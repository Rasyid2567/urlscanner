import { useEffect, useState } from 'react';
import type { DomainItem, JobItem, QueueCounts } from '../types';

export function useJobsSSE(onDomainUpdate?: (domain: DomainItem) => void) {
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [counts, setCounts] = useState<QueueCounts | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const es = new EventSource('/api/jobs/stream');

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    es.addEventListener('snapshot', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          jobs: JobItem[];
          counts: QueueCounts;
        };
        setJobs(data.jobs);
        setCounts(data.counts);
      } catch {
        // Ignore parse error
      }
    });

    es.addEventListener('job_update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { job: JobItem };
        setJobs((prev) => {
          const idx = prev.findIndex((j) => j.id === data.job.id);
          if (idx === -1) return [data.job, ...prev].slice(0, 25);
          const next = [...prev];
          next[idx] = data.job;
          return next;
        });
      } catch {
        // Ignore
      }
    });

    es.addEventListener('stats_update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { counts: QueueCounts };
        setCounts(data.counts);
      } catch {
        // Ignore
      }
    });

    es.addEventListener('domain_update', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { domain: DomainItem };
        onDomainUpdate?.(data.domain);
      } catch {
        // Ignore
      }
    });

    return () => {
      es.close();
    };
  }, [onDomainUpdate]);

  return { jobs, counts, setCounts, connected };
}
