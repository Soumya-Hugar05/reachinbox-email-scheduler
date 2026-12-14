import { FileText, Upload, X } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { parseRecipientFile, RecipientFileError, type ParsedRecipients } from '../utils/recipients';
import { cn } from '../utils/cn';
import { Button } from './ui/Button';

export interface RecipientFile {
  name: string;
  size: number;
  parsed: ParsedRecipients;
}

interface Props {
  value: RecipientFile | null;
  onChange: (file: RecipientFile | null) => void;
  maxRecipients: number;
  error?: string | null;
}

export function RecipientUpload({ value, onChange, maxRecipients, error }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const handle = async (file: File | undefined) => {
    if (!file) return;
    setParseError(null);
    setBusy(true);
    try {
      const parsed = await parseRecipientFile(file);
      if (parsed.valid.length === 0) setParseError('No valid email addresses were found in this file.');
      onChange({ name: file.name, size: file.size, parsed });
    } catch (err) {
      setParseError(err instanceof RecipientFileError ? err.message : 'The file could not be read.');
      onChange(null);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void handle(e.dataTransfer.files[0]);
  };

  const tooMany = value && value.parsed.valid.length > maxRecipients;
  const message = parseError ?? (tooMany ? `Too many recipients: the limit is ${maxRecipients.toLocaleString()} per campaign.` : error);

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        className="sr-only"
        data-testid="recipient-file"
        aria-label="Upload recipients file"
        onChange={(e) => void handle(e.target.files?.[0])}
      />
      {!value ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            'flex flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-6 text-center',
            dragging ? 'border-accent bg-accent-soft/40' : message ? 'border-danger' : 'border-line-strong',
          )}
        >
          <Upload className="size-5 text-ink-3" />
          <p className="text-sm text-ink-2">Drop a CSV or TXT file here</p>
          <Button size="sm" loading={busy} onClick={() => input.current?.click()}>
            Choose file
          </Button>
          <p className="text-xs text-ink-3">One address per line or comma separated · CSV files with an “email” column · max 5 MB</p>
        </div>
      ) : (
        <div className={cn('rounded-md border px-3 py-2.5', message ? 'border-danger' : 'border-line-strong')}>
          <div className="flex items-center gap-2.5">
            <FileText className="size-4 shrink-0 text-ink-3" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{value.name}</p>
              <p className="text-xs text-ink-3">
                {(value.size / 1024).toFixed(1)} KB{value.parsed.column ? ` · column “${value.parsed.column}”` : ''}
              </p>
            </div>
            <Button size="sm" variant="ghost" loading={busy} onClick={() => input.current?.click()}>
              Replace
            </Button>
            <Button size="sm" variant="ghost" aria-label="Remove file" icon={<X className="size-4" />} onClick={() => onChange(null)} />
          </div>
          <dl className="mt-2.5 grid grid-cols-3 gap-2 border-t border-line pt-2.5 text-center" data-testid="recipient-counts">
            <div>
              <dt className="text-xs text-ink-3">Valid</dt>
              <dd className="text-sm font-semibold text-success tabular-nums">{value.parsed.valid.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Invalid</dt>
              <dd className={cn('text-sm font-semibold tabular-nums', value.parsed.invalid.length ? 'text-danger' : 'text-ink-2')}>{value.parsed.invalid.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-3">Duplicates</dt>
              <dd className="text-sm font-semibold text-ink-2 tabular-nums">{value.parsed.duplicates.length.toLocaleString()}</dd>
            </div>
          </dl>
          {value.parsed.invalid.length > 0 && (
            <p className="mt-2 truncate text-xs text-ink-3" title={value.parsed.invalid.slice(0, 20).join(', ')}>
              Skipped: {value.parsed.invalid.slice(0, 3).join(', ')}
              {value.parsed.invalid.length > 3 ? ` and ${value.parsed.invalid.length - 3} more` : ''}
            </p>
          )}
        </div>
      )}
      {message && (
        <p className="mt-1.5 text-xs text-danger" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}
