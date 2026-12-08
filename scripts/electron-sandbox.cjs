'use strict';
/**
 * The GUI tests start Electron. Inside a macOS Seatbelt sandbox, such as an agent's command
 * sandbox, Electron dies at start-up because it may not register its Mach port, and the test
 * then only reports that it "did not complete". This names the cause instead.
 *
 * A bare "sandbox_extension_issue_file_to_process failed" line is only a warning (`electron
 * --version` prints it and still works), so it is not taken as the sign.
 */
const SIGN = /bootstrap_check_in\b[^\n]*Permission denied/;

function sandboxHint(output) {
  if (!SIGN.test(String(output || ''))) return '';
  return 'Electron could not start: this shell runs inside a macOS sandbox, which refuses the Mach port '
    + 'Electron registers at start-up (bootstrap_check_in: Permission denied). Run the GUI tests '
    + '(test:electron, test:window, test:appearance, test:editing, test:ui) outside the sandbox.';
}

module.exports = { sandboxHint };
