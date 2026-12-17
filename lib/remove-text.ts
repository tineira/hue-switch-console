// What Switches says when removing a switch or a Bridge fails (docs/device-api.md: DELETE
// /api/switches/{mac} answers `409 switch_blocked` and `503 busy`; every write can answer
// `403 invalid_origin`).

export function removeErrorText(error: string | undefined, name: string): string {
  switch (error) {
    case "bridge_has_switches":
      return `${name} still has switches. Remove them first.`;
    case "switch_blocked":
      return `${name} is blocked, so it can't be removed. Link it to the console again in Setup first.`;
    case "busy":
      return `The console is busy with ${name}. Try again in a moment.`;
    case "invalid_origin":
      return `Could not remove ${name}: the console didn't accept it from this page. Reload the page.`;
    default:
      return `Could not remove ${name}. Try again.`;
  }
}
