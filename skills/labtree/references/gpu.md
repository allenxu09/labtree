# Decide whether to spend GPU time

1. **Value.** Identify the decision this run changes. Check cached results,
   checkpoints, duplicate jobs and comparable prior failures. Agree on baseline,
   pass/fail criteria, stop conditions and a time/GPU budget. Save the gate
   with `labtree update <node> --pass-criteria "..."`. Do cheap CPU checks first.
2. **Allocation.** Only the authorized owner launches. Prefer the project's
   scheduler and respect its device mapping. Otherwise require explicit host
   and device assignments. Check the actual queue and processes immediately
   before launch. If configured, check `labtree gpu --json` for `configured`,
   `ok`, freshness, node, workers and GPU IDs. Idle, missing or stale telemetry
   grants no allocation. If ownership conflicts, defer the launch and continue
   offline checks. Never evict others or override scheduler visibility.
3. **Scale.** Use the smallest viable pilot to verify data, memory headroom,
   throughput, evaluation and checkpoint recovery. Scale after it works.
   Use multiple devices for measured memory or throughput needs. Prefer
   independent seeds for uncertainty. Preserve effective batch and comparison
   conditions. Separate output directories per run and seed.
4. **Handoff.** Record owner, job ID, host/allocation, config, seed, output,
   budget and next check in the round. On resume, reconcile live job and last
   checkpoint before retrying. Stop only your authorized jobs at agreed gates,
   budget or invalid execution. An OOM is not a failed hypothesis. Verify exit
   and release, sync results, clear ETA and record actual cost if available.

For competing jobs, run the cheapest check that can eliminate a branch first.
Estimate GPU-hours as device count × measured hours, including repeats. Compare
time to a useful answer and total cost. Set a minimum observation window before
early stopping. A noisy early dip alone is insufficient. When a single model fits,
benchmark a short representative step before deciding between more seeds and
distributed training. For multi-device runs, check per-rank memory, communication
cost, global batch and throughput. Use the scheduler's logical IDs inside a job.
For example, with `CUDA_VISIBLE_DEVICES=2,1`, CUDA device 0 is the first listed
device. Do not assume the ordinal in the process equals the host index.

For a configured probe, keep the top-level `node_id`, ETA, worker names,
`gpu_ids` and `eval_history` tied to the actual run. Compare device memory
and utilization with scheduler/job identity. Sync only copies results. Do not paste raw logs, credentials or the whole probe
response into handoffs.

## Further reading

- [CUDA device visibility and ordering](https://docs.nvidia.com/cuda/cuda-programming-guide/05-appendices/environment-variables.html)
- [Slurm GPU allocations and job steps](https://slurm.schedmd.com/gres.html)
- [Trial scheduling and grace periods](https://docs.ray.io/en/latest/tune/api/schedulers.html)
