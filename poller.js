export function startPoller({ intervalMs, pollFn, onTick }) {
  const timer = setInterval(async () => {
    try {
      await pollFn();
    } catch (err) {
    
    } finally {
      if (onTick) onTick();
    }
  }, intervalMs);

  return () => clearInterval(timer);
}