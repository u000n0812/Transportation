'use client';

import { useState } from 'react';
import { api, errorText } from '@/components/client-api';

export function LoginForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [needOtp, setNeedOtp] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        const r = await api<{ home: string }>('/api/auth/login', { body: { email, password, otp: needOtp ? otp : undefined } });
        setBusy(false);
        if (!r.ok) {
          // 관리자 2단계 인증: 비밀번호 확인 후 OTP 입력 단계로 전환
          if (r.error.code === 'MFA_REQUIRED') setNeedOtp(true);
          return setErr(errorText(r));
        }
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
      {needOtp && (
        <div>
          <label className="label" htmlFor="otp">
            인증 코드 (6자리)
          </label>
          <input
            id="otp"
            className="input"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
            required
            autoFocus
          />
        </div>
      )}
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
