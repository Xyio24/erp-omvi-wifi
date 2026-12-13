-- ===========================================================================
-- NOC time-series (TimescaleDB)
-- ===========================================================================
SELECT create_hypertable('onu_optical', by_range('time', INTERVAL '7 days'));
--> statement-breakpoint
SELECT create_hypertable('onu_state_samples', by_range('time', INTERVAL '7 days'));
--> statement-breakpoint
SELECT create_hypertable('traffic_samples', by_range('time', INTERVAL '1 day'));
--> statement-breakpoint

-- Kompresi kolumnar per pelanggan untuk data yang sudah lewat beberapa hari
ALTER TABLE onu_optical SET (timescaledb.enable_columnstore = true, timescaledb.segmentby = 'subscription_id', timescaledb.orderby = 'time DESC');
--> statement-breakpoint
ALTER TABLE onu_state_samples SET (timescaledb.enable_columnstore = true, timescaledb.segmentby = 'subscription_id', timescaledb.orderby = 'time DESC');
--> statement-breakpoint
ALTER TABLE traffic_samples SET (timescaledb.enable_columnstore = true, timescaledb.segmentby = 'subscription_id', timescaledb.orderby = 'time DESC');
--> statement-breakpoint
CALL add_columnstore_policy('onu_optical', after => INTERVAL '7 days');
--> statement-breakpoint
CALL add_columnstore_policy('onu_state_samples', after => INTERVAL '7 days');
--> statement-breakpoint
CALL add_columnstore_policy('traffic_samples', after => INTERVAL '2 days');
--> statement-breakpoint

-- Agregat traffic per jam (disimpan ~1 tahun; data mentah 30 hari)
CREATE MATERIALIZED VIEW traffic_hourly WITH (timescaledb.continuous) AS
SELECT
  time_bucket(INTERVAL '1 hour', "time") AS bucket,
  subscription_id,
  avg(rx_bps)::bigint AS rx_bps_avg,
  max(rx_bps) AS rx_bps_max,
  avg(tx_bps)::bigint AS tx_bps_avg,
  max(tx_bps) AS tx_bps_max,
  avg(CASE WHEN online THEN 1.0 ELSE 0.0 END)::real AS online_ratio,
  count(*) AS samples
FROM traffic_samples
GROUP BY 1, 2
WITH NO DATA;
--> statement-breakpoint
SELECT add_continuous_aggregate_policy('traffic_hourly', start_offset => INTERVAL '3 hours', end_offset => INTERVAL '1 hour', schedule_interval => INTERVAL '30 minutes');
--> statement-breakpoint

-- Retensi
SELECT add_retention_policy('traffic_samples', drop_after => INTERVAL '30 days');
--> statement-breakpoint
SELECT add_retention_policy('traffic_hourly', drop_after => INTERVAL '400 days');
--> statement-breakpoint
SELECT add_retention_policy('onu_state_samples', drop_after => INTERVAL '180 days');
--> statement-breakpoint
SELECT add_retention_policy('onu_optical', drop_after => INTERVAL '400 days');
--> statement-breakpoint

-- ===========================================================================
-- View saldo (dihitung dari mutasi, bukan disimpan) -> tidak bisa "selisih" seperti sheet
-- ===========================================================================
CREATE VIEW stock_balances AS
SELECT
  i.id AS item_id,
  COALESCE(SUM(
    CASE m.type
      WHEN 'in' THEN m.qty
      WHEN 'return' THEN m.qty
      WHEN 'out' THEN -m.qty
      ELSE m.qty -- adjust: boleh negatif
    END
  ), 0)::double precision AS qty
FROM items i
LEFT JOIN stock_movements m ON m.item_id = i.id
GROUP BY i.id;
--> statement-breakpoint
CREATE VIEW cash_account_balances AS
SELECT
  a.id AS account_id,
  (a.opening_balance + COALESCE(SUM(CASE t.direction WHEN 'in' THEN t.amount ELSE -t.amount END), 0))::bigint AS balance
FROM cash_accounts a
LEFT JOIN cash_transactions t ON t.account_id = a.id
GROUP BY a.id, a.opening_balance;
--> statement-breakpoint

-- ===========================================================================
-- Pencarian pelanggan (ILIKE cepat & toleran salah ketik)
-- ===========================================================================
CREATE INDEX customers_name_trgm ON customers USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX customers_address_trgm ON customers USING gin (address gin_trgm_ops);
