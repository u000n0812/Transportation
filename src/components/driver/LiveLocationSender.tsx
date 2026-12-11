'use client';

import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../client-api';

/**
 * live 모드 위치 전송 (ADR-005).
 * 서버가 렌더 조건(LOCATION_TRACKING_MODE=live + 활성 동의 + 진행 중 route)을 확인한 경우에만 화면에 나타난다.
 * - 브라우저 위치 권한 → watchPosition, 최소 간격(기본 60초)으로만 전송
 * - 기사가 언제든 일시중지할 수 있고, route 종료/화면 이탈 시 즉시 중단
 * - 서버도 진행 중 본인 route 가 아니면 저장을 거부한다
 */
export function LiveLocationSender({ routeId, intervalSec = 60 }: { routeId: string; intervalSec?: number }) {
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState('위치 권한 확인 중');
  const lastSent = useRef(0);

  useEffect(() => {
    if (paused) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      queueMicrotask(() => setStatus('이 기기는 위치 기능을 지원하지 않습니다.'));
      return;
    }
    const id = navigator.geolocation.watchPosition(
      async (pos) => {
        const now = Date.now();
        if (now - lastSent.current < intervalSec * 1000) return;
        lastSent.current = now;
        const r = await api('/api/driver/location', { body: { lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), routeId } });
        setStatus(r.ok ? `전송됨 ${new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })}` : `전송 실패: ${errorText(r)}`);
      },
      (err) => setStatus(err.code === err.PERMISSION_DENIED ? '위치 권한이 거부되었습니다. 브라우저 설정에서 허용할 수 있습니다.' : '위치를 가져오지 못했습니다.'),
      { enableHighAccuracy: false, maximumAge: 30_000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [paused, routeId, intervalSec]);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-sky-50 p-2 text-xs text-sky-900" data-testid="live-location">
      <span className="font-semibold">위치 공유 {paused ? '일시중지' : '중'}</span>
      <span>{paused ? '고객에게 순서 기준 안내만 제공됩니다.' : status}</span>
      <button type="button" className="btn-secondary btn-sm ml-auto" onClick={() => setPaused((p) => !p)}>
        {paused ? '다시 공유' : '일시중지'}
      </button>
    </div>
  );
}
