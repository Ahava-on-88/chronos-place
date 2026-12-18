/** Check-in time labels for the date safety page (TASKS M5.7). Times are in the browser's zone. */

/** "21:30", or "Sat 21:30" when it isn't today. */
export function formatDue(dueAt: Date, now: Date): string {
  const time = dueAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (dueAt.toDateString() === now.toDateString()) return time;
  return `${dueAt.toLocaleDateString('en-GB', { weekday: 'short' })} ${time}`;
}

/** "1 hour 5 minutes left", or "Time's up" once it has passed. */
export function timeLeft(dueAt: Date, now: Date): string {
  const minutes = Math.ceil((dueAt.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "Time's up";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [
    ...(hours > 0 ? [`${String(hours)} ${hours === 1 ? 'hour' : 'hours'}`] : []),
    ...(rest > 0 ? [`${String(rest)} ${rest === 1 ? 'minute' : 'minutes'}`] : []),
  ];
  return `${parts.join(' ')} left`;
}
