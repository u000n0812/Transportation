-- 기사 확정 이후 수령일·시간대 고정 + 확정 보상액 소급 변경 금지 (애플리케이션 우회 방지용 DB 최종 방어선)
CREATE OR REPLACE FUNCTION bookings_lock_confirmed() RETURNS trigger AS $$
BEGIN
  IF OLD.driver_confirmed_at IS NOT NULL AND OLD.status IN ('PENDING_PAYMENT', 'CONFIRMED') THEN
    IF NEW.delivery_date IS DISTINCT FROM OLD.delivery_date
       OR NEW.window_start IS DISTINCT FROM OLD.window_start
       OR NEW.window_end IS DISTINCT FROM OLD.window_end
       OR NEW.slot_id IS DISTINCT FROM OLD.slot_id THEN
      RAISE EXCEPTION 'BOOKING_DATE_LOCKED: 기사 확정 예약의 날짜·시간대는 바꿀 수 없습니다 (%)', OLD.code USING ERRCODE = 'P0001';
    END IF;
    IF OLD.driver_pay_krw IS NOT NULL AND (NEW.driver_pay_krw IS DISTINCT FROM OLD.driver_pay_krw OR NEW.driver_fee_rate IS DISTINCT FROM OLD.driver_fee_rate) THEN
      RAISE EXCEPTION 'DRIVER_PAY_LOCKED: 확정된 기사 보상액은 바꿀 수 없습니다 (%)', OLD.code USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bookings_lock_confirmed_trg ON bookings;
--> statement-breakpoint
CREATE TRIGGER bookings_lock_confirmed_trg BEFORE UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION bookings_lock_confirmed();
