// The time the speed tests measure: what the test's own thread spends on the processor, in milliseconds. A clock on
// the wall also counts the time other programs hold the processor, so a busy machine failed a guard that had not
// slowed down.
export function processorTime(work: () => void): number {
  const before = process.threadCpuUsage();
  work();
  const { user, system } = process.threadCpuUsage(before);
  return (user + system) / 1000;
}
