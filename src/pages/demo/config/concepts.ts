export const concepts = {
  patient: {
    name: 'Cardinality',
    icon: 'UserRound',
    action: 'Set use to official',
    note: 'This identifier has no use. Try marking it as the official identifier.',
  },
  reading: {
    name: 'FHIRPath invariant',
    icon: 'Activity',
    action: 'Add valueBoolean = true',
    note: 'This final reading has no value. Try adding a Boolean result.',
  },
  binding: {
    name: 'Value set binding',
    icon: 'Database',
    action: 'Try a running device',
    note: 'The code retired is outside MeasuredStates. Compare it with a device in the running state.',
  },
}
