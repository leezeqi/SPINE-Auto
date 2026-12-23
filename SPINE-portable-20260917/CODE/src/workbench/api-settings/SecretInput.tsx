import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useState } from 'react';

export function SecretInput({
  value,
  onChange,
  placeholder,
  ariaLabel = 'API Key',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <span className="secret-input-wrap">
      <KeyRound size={15} aria-hidden="true" />
      <textarea
        aria-label={ariaLabel}
        aria-multiline="false"
        autoCapitalize="none"
        autoComplete="off"
        className={revealed ? '' : 'is-masked'}
        data-1p-ignore="true"
        data-bwignore="true"
        data-form-type="other"
        data-lpignore="true"
        placeholder={placeholder}
        rows={1}
        spellCheck={false}
        value={value}
        wrap="off"
        onChange={(event) => onChange(event.target.value.replace(/[\r\n]/g, ''))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      <button
        aria-label={revealed ? '隐藏 API Key' : '显示 API Key'}
        className="secret-reveal-button"
        type="button"
        onClick={() => setRevealed((current) => !current)}
      >
        {revealed ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </span>
  );
}
