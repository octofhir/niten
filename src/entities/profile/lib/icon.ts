export const profileIcon = (p: { type?: string }) =>
  p.type === 'Extension'
    ? 'Puzzle'
    : p.type === 'Observation'
    ? 'Activity'
    : p.type === 'Patient'
    ? 'UserRound'
    : 'Box'
