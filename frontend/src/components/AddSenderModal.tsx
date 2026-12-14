import { useState, type FormEvent } from 'react';
import { useConfig, useCreateSender } from '../hooks/queries';
import type { CreateSenderInput, Sender } from '../types/api';
import { cn } from '../utils/cn';
import { Button } from './ui/Button';
import { Field, Input } from './ui/Field';
import { Modal } from './ui/Modal';
import { InlineError } from './ui/States';
import { useToast } from './ui/toastContext';

type Mode = 'ethereal' | 'default' | 'smtp';

export function AddSenderModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated?: (s: Sender) => void }) {
  const { data: config } = useConfig();
  const create = useCreateSender();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>('ethereal');
  const [form, setForm] = useState({ name: '', email: '', smtpHost: 'smtp.ethereal.email', smtpPort: '587', smtpSecure: false, smtpUser: '', smtpPass: '', hourlyLimit: '' });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const max = config?.limits.maxEmailsPerHourPerSender;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const hourlyLimit = form.hourlyLimit ? Number(form.hourlyLimit) : null;
    const name = form.name.trim() || (mode === 'smtp' ? form.email : 'Ethereal sender');
    const input: CreateSenderInput =
      mode === 'smtp'
        ? { type: 'smtp', name, email: form.email.trim(), smtpHost: form.smtpHost.trim(), smtpPort: Number(form.smtpPort), smtpSecure: form.smtpSecure, smtpUser: form.smtpUser.trim(), smtpPass: form.smtpPass, hourlyLimit }
        : { type: mode, name, hourlyLimit };
    create.mutate(input, {
      onSuccess: (sender) => {
        toast.success('Sender added', `${sender.email} verified and ready to send.`);
        onCreated?.(sender);
        onClose();
        setForm((f) => ({ ...f, smtpPass: '' }));
      },
    });
  };

  const modes: Array<{ id: Mode; label: string; hint: string; disabled?: boolean }> = [
    { id: 'ethereal', label: 'New Ethereal inbox', hint: 'Creates a fresh test account on ethereal.email' },
    { id: 'default', label: 'Server default', hint: 'Uses SMTP_USER / SMTP_PASS from the server', disabled: !config?.defaultSenderAvailable },
    { id: 'smtp', label: 'Custom SMTP', hint: 'Any SMTP server you have credentials for' },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add sender"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="add-sender" loading={create.isPending}>
            {create.isPending ? 'Verifying…' : 'Add sender'}
          </Button>
        </>
      }
    >
      <form id="add-sender" onSubmit={submit} className="space-y-4">
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-[13px] font-medium text-ink-2">Account</legend>
          {modes.map((m) => (
            <label
              key={m.id}
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5',
                mode === m.id ? 'border-accent bg-accent-soft/40' : 'border-line',
                m.disabled && 'cursor-not-allowed opacity-50',
              )}
            >
              <input type="radio" name="mode" className="mt-0.5 accent-[var(--color-accent)]" checked={mode === m.id} disabled={m.disabled} onChange={() => setMode(m.id)} />
              <span>
                <span className="block text-sm font-medium">{m.label}</span>
                <span className="block text-xs text-ink-3">{m.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <Field label="Display name" hint="Shown as the sender name in the From header">
          {(p) => <Input id={p.id} aria-describedby={p.describedBy} value={form.name} onChange={set('name')} placeholder="e.g. Sales team" maxLength={100} />}
        </Field>

        {mode === 'smtp' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From address" required className="sm:col-span-2">
              {(p) => <Input id={p.id} type="email" required value={form.email} onChange={set('email')} />}
            </Field>
            <Field label="SMTP host" required>
              {(p) => <Input id={p.id} required value={form.smtpHost} onChange={set('smtpHost')} />}
            </Field>
            <Field label="Port" required>
              {(p) => <Input id={p.id} type="number" min={1} max={65535} required value={form.smtpPort} onChange={set('smtpPort')} />}
            </Field>
            <Field label="Username" required>
              {(p) => <Input id={p.id} required autoComplete="off" value={form.smtpUser} onChange={set('smtpUser')} />}
            </Field>
            <Field label="Password" required hint="Stored encrypted; never shown again">
              {(p) => <Input id={p.id} aria-describedby={p.describedBy} type="password" required autoComplete="new-password" value={form.smtpPass} onChange={set('smtpPass')} />}
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={form.smtpSecure} onChange={set('smtpSecure')} className="accent-[var(--color-accent)]" />
              Implicit TLS (port 465). Leave unchecked for STARTTLS on 587.
            </label>
          </div>
        )}

        <Field label="Sender hourly limit" hint={`Optional. Capped at the server maximum${max ? ` of ${max}` : ''}.`}>
          {(p) => <Input id={p.id} aria-describedby={p.describedBy} type="number" min={1} max={max} value={form.hourlyLimit} onChange={set('hourlyLimit')} placeholder={max ? String(max) : ''} />}
        </Field>

        {create.error && <InlineError message={(create.error as Error).message} />}
      </form>
    </Modal>
  );
}
