/**
 * The only ports that the browser's gates use. Commands with localhost can reach
 * these and those below, so each gate has a password.
 */
export const GATE_PORTS = portsFrom(47_610, 8);

/** Those of the gates for commands. */
export const COMMAND_GATE_PORTS = portsFrom(47_620, 16);

/** None of them is a server that anyone would want to open. */
export const EVERY_GATE_PORT = [...GATE_PORTS, ...COMMAND_GATE_PORTS];

function portsFrom(first: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => first + index);
}
