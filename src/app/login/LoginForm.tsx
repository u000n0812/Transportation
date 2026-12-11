'use client';

import { useState } from 'react';
import { api, errorText } from '@/components/client-api';

export function LoginForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        const r = await api<{ home: string }>('/api/auth/login', { body: { email, password } });
        setBusy(false);
        if (!r.ok) return setErr(errorText(r));
        window.location.href = r.data.home;
      }}
    >
      <div>
        <label className="label" htmlFor="email">
          이메일
        </label>
        <input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div>
        <label className="label" htmlFor="password">
          비밀번호
        </label>
        <input id="password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </div>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      <button type="submit" className="btn-primary w-full" disabled={busy} data-testid="login-submit">
        {busy ? '로그인 중…' : '로그인'}
      </button>
    </form>
  );
}
