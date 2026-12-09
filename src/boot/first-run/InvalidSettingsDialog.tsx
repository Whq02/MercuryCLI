import React from 'react';
import { useTimer } from '../../screen/effects/effects.js';
import { Text } from '../../screen/themedRenderer.js';
import type { ValidationError } from '../../platform/settings/validation.js';
import { Select } from '../../screen/select/index.js';
import { Dialog } from '../../screen/theme/Dialog.js';
import { ValidationErrorsList } from './ValidationErrorsList.js';
import { startTimeout, stopTimeout } from '../../platform/async/timers.js';

type Props = {
  settingsErrors: ValidationError[];
  onContinue: () => void;
  onExit: () => void;
  onFix?: () => void;
  onRemove?: () => void;
};

function isHardError(error: ValidationError): boolean {
  if (error.severity === 'warning') return false;
  return error.mcpErrorMetadata?.severity !== 'warning';
}

export function InvalidSettingsDialog({
  settingsErrors,
  onContinue,
  onExit,
  onFix,
  onRemove,
}: Props): React.ReactNode {
  const [inputArmed, setInputArmed] = React.useState(false);
  useTimer(() => {
    const timer = startTimeout(() => setInputArmed(true), 350);
    return () => stopTimeout(timer);
  }, []);
  function handleSelect(value: 'exit' | 'fix' | 'continue' | 'remove'): void {
    if (!inputArmed) return;
    if (value === 'exit') {
      onExit();
    } else if (value === 'fix') {
      onFix?.();
    } else if (value === 'remove') {
      onRemove?.();
    } else {
      onContinue();
    }
  }

  const hasHardErrors = settingsErrors.some(isHardError);
  const keptCount = settingsErrors.filter(error => error.kept === true).length;
  const allKept = keptCount === settingsErrors.length;

  const continueOption = {
    label: allKept ? 'Continue' : 'Continue without these settings',
    value: 'continue' as const,
  };
  const fixOption = { label: 'Fix with Mercury', value: 'fix' as const };
  const exitOption = { label: 'Exit and fix manually', value: 'exit' as const };
  const removeOption = {
    label: 'Remove these fields and continue',
    value: 'remove' as const,
  };
  const removeOptions = onRemove ? [removeOption] : [];
  const fixOptions = onFix ? [fixOption] : [];

  const options: Array<{
    label: string;
    value: 'exit' | 'fix' | 'continue' | 'remove';
  }> = hasHardErrors
    ? [...fixOptions, exitOption, ...removeOptions, continueOption]
    : [...removeOptions, continueOption, ...fixOptions, exitOption];

  const title = hasHardErrors ? 'Settings Error' : 'Settings Warning';
  const rawOnCancel = hasHardErrors ? onExit : onContinue;
  const onCancel = (): void => {
    if (inputArmed) rawOnCancel();
  };

  const skipText = hasHardErrors
    ? 'A file with an error is left out whole; none of its settings are in effect.'
    : allKept
      ? 'The rules listed above stay in force as written; the rest of the file is in effect.'
      : keptCount > 0
        ? 'The rules marked "stays in force" stay as written; the other values listed were skipped; the rest of the file is in effect.'
        : 'The values listed above were skipped; the rest of the file is in effect.';
  const footerText = onRemove
    ? `${skipText} Removing deletes the unrecognized fields from the file where they sit and keeps every other setting.`
    : skipText;

  return (
    <Dialog title={title} onCancel={onCancel} color="warning">
      <ValidationErrorsList errors={settingsErrors} />
      <Text dimColor={true}>{footerText}</Text>
      <Select options={options} onChange={handleSelect} />
    </Dialog>
  );
}
