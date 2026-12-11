'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

/** 관리자 2단계 인증(TOTP) 등록/해제 */
export function MfaSetup({ enabled, required }: { enabled: boolean; required: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const post = async (body: unknown) => api<{ secret: string; otpauthUri: string }>('/api/auth/mfa', { body });
  return (
    <section className="card space-y-3" data-testid="mfa-setup">
      <h2 className="font-semibold">2단계 인증 (TOTP)</h2>
      <p className="text-sm">
        상태: <b data-testid="mfa-state">{enabled ? '사용 중' : '미사용'}</b>
        {required && <span className="ml-2 text-xs text-amber-700">(이 환경은 관리자 2단계 인증이 필수입니다)</span>}
      </p>
      {!enabled && !setup && (
        <button
          className="btn-primary btn-sm"
          onClick={async () => {
            const r = await post({ action: 'setup' });
            if (!r.ok) return setMsg(errorText(r));
            setSetup(r.data);
            setMsg(null);
          }}
          data-testid="mfa-begin"
        >
          등록 시작
        </button>
      )}
      {setup && (
        <div className="space-y-2 text-sm">
          <p>인증 앱(Google Authenticator, Microsoft Authenticator 등)에서 &quot;설정 키 입력&quot;으로 아래 키를 등록하세요. 키는 다시 표시되지 않습니다.</p>
          <p className="break-all rounded bg-slate-100 p-2 font-mono text-xs" data-testid="mfa-secret">
            {setup.secret}
          </p>
          <details className="text-xs text-slate-500">
            <summary>otpauth URI (QR 생성기에 붙여넣기 가능)</summary>
            <p className="break-all font-mono">{setup.otpauthUri}</p>
          </details>
        </div>
      )}
      {(setup || enabled) && (
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="label" htmlFor="mfa-code">
              인증 코드
            </label>
            <input id="mfa-code" className="input w-32" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </div>
          {!enabled ? (
            <button
              className="btn-primary btn-sm"
              disabled={code.length !== 6}
              data-testid="mfa-enable"
              onClick={async () => {
                const r = await post({ action: 'enable', code });
                if (!r.ok) return setMsg(errorText(r));
                setMsg('2단계 인증이 활성화되었습니다. 다음 로그인부터 코드가 필요합니다.');
                setSetup(null);
                setCode('');
                router.refresh();
              }}
            >
              활성화
            </button>
          ) : (
            !required && (
              <button
                className="btn-danger btn-sm"
                disabled={code.length !== 6}
                onClick={async () => {
                  const r = await post({ action: 'disable', code });
                  if (!r.ok) return setMsg(errorText(r));
                  setMsg('2단계 인증이 해제되었습니다.');
                  setCode('');
                  router.refresh();
                }}
              >
                해제
              </button>
            )
          )}
        </div>
      )}
      {msg && (
        <p role="status" className="text-sm text-slate-700">
          {msg}
        </p>
      )}
    </section>
  );
}
