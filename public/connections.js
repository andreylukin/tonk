// Only short, standalone connection requests bypass inference. Requests with
// additional work go to the model so that work can continue after consent.
export function connectionShortcut(text) {
  const prompt = text.trim().toLowerCase().replace(/[.!?]+$/, '')
    .replace(/,? (?:set it up )?(?:so i (?:can )?)?(?:log|sign) in (?:using|with|through) chrome$/, '');
  const command = prompt.match(/^\/connect\s+([a-z][a-z0-9-]{0,39})$/);
  if (command) return ['chrome','tonk'].includes(command[1]) ? null : command[1];
  const match = prompt.match(/^(?:please |i want to )?(?:connect|set up|link) parallel(?:[ -](search|task))?(?: mcp)?(?: in tonk)?(?: (?:using|with|through) chrome)?$/);
  return match ? (match[1] === 'task' ? 'parallel-task' : 'parallel') : null;
}
