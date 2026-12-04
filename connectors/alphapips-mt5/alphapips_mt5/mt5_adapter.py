"""
Mockable strictly read-only MetaTrader 5 terminal adapter.

Notice:
- Uses ONLY MetaQuotes' read-only retrieval and specification functions.
- Does NOT import, wrap, expose, or invoke order_send(), order_check(),
  or any trade execution / modification function.
- Prefers attaching to the already logged-in MT5 terminal session via
  initialize(path=...) without calling login() with stored passwords.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple


def _clean_num_str(val: Optional[float], default: str = "0") -> str:
    if val is None:
        return default
    try:
        d = Decimal(str(val))
        if d.is_zero():
            return "0"
        s = format(d.normalize(), "f")
        if "." in s:
            s = s.rstrip("0").rstrip(".")
        return s or "0"
    except Exception:
        return str(val)


def _to_cents(val: Optional[float]) -> int:
    if val is None:
        return 0
    return int(round(float(val) * 100))


def _iso_utc_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _ts_to_iso_utc(epoch_sec: Optional[float]) -> Optional[str]:
    if not epoch_sec:
        return None
    return _iso_utc_z(datetime.fromtimestamp(float(epoch_sec), tz=timezone.utc))


class Mt5TerminalAdapter(ABC):
    """Abstract read-only interface implemented by RealMetaTrader5Adapter and SimulatedMt5Adapter."""

    @abstractmethod
    def initialize(self, terminal_path: Optional[str] = None) -> bool:
        ...

    @abstractmethod
    def shutdown(self) -> None:
        ...

    @abstractmethod
    def last_error(self) -> Tuple[int, str]:
        ...

    @abstractmethod
    def version(self) -> Optional[Tuple[int, int, str]]:
        ...

    @abstractmethod
    def terminal_info(self) -> Optional[Dict[str, Any]]:
        ...

    @abstractmethod
    def account_info(self) -> Optional[Dict[str, Any]]:
        ...

    @abstractmethod
    def positions_get(self) -> List[Dict[str, Any]]:
        ...

    @abstractmethod
    def orders_get(self) -> List[Dict[str, Any]]:
        ...

    @abstractmethod
    def history_orders_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        ...

    @abstractmethod
    def history_deals_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        ...

    @abstractmethod
    def symbol_info(self, symbol: str) -> Optional[Dict[str, Any]]:
        ...

    @abstractmethod
    def symbol_info_tick(self, symbol: str) -> Optional[Dict[str, Any]]:
        ...


_DEAL_TYPE_MAP = {
    0: "buy",
    1: "sell",
    2: "balance",
    3: "credit",
    4: "charge",
    5: "correction",
    6: "bonus",
    7: "commission",
    8: "commission_daily",
    9: "commission_monthly",
    10: "commission_agent_daily",
    11: "commission_agent_monthly",
    12: "interest",
    15: "dividend",
    18: "tax",
}

_DEAL_ENTRY_MAP = {
    0: "in",
    1: "out",
    2: "inout",
    3: "out_by",
}

_ORDER_TYPE_MAP = {
    0: "buy",
    1: "sell",
    2: "buy_limit",
    3: "sell_limit",
    4: "buy_stop",
    5: "sell_stop",
    6: "buy_stop_limit",
    7: "sell_stop_limit",
    8: "close_by",
}

_ORDER_STATE_MAP = {
    0: "started",
    1: "placed",
    2: "canceled",
    3: "partial",
    4: "filled",
    5: "rejected",
    6: "expired",
    7: "request_add",
    8: "request_modify",
    9: "request_cancel",
}


class RealMetaTrader5Adapter(Mt5TerminalAdapter):
    """
    Production adapter delegating strictly read-only calls to the official
    MetaQuotes `MetaTrader5` Python package.
    """

    def __init__(self) -> None:
        self._mt5 = None

    def _pkg(self):
        if self._mt5 is None:
            import MetaTrader5 as mt5  # type: ignore

            self._mt5 = mt5
        return self._mt5

    def initialize(self, terminal_path: Optional[str] = None) -> bool:
        mt5 = self._pkg()
        if terminal_path:
            return bool(mt5.initialize(path=terminal_path))
        return bool(mt5.initialize())

    def shutdown(self) -> None:
        if self._mt5 is not None:
            self._mt5.shutdown()

    def last_error(self) -> Tuple[int, str]:
        mt5 = self._pkg()
        err = mt5.last_error()
        return (int(err[0]), str(err[1])) if err else (-1, "Unknown MT5 error")

    def version(self) -> Optional[Tuple[int, int, str]]:
        mt5 = self._pkg()
        v = mt5.version()
        return (int(v[0]), int(v[1]), str(v[2])) if v else None

    def terminal_info(self) -> Optional[Dict[str, Any]]:
        mt5 = self._pkg()
        ti = mt5.terminal_info()
        if ti is None:
            return None
        return {
            "path": getattr(ti, "path", ""),
            "name": getattr(ti, "name", ""),
            "company": getattr(ti, "company", ""),
            "build": str(getattr(ti, "build", "")),
            "connected": bool(getattr(ti, "connected", False)),
            "trade_allowed": bool(getattr(ti, "trade_allowed", False)),
        }

    def account_info(self) -> Optional[Dict[str, Any]]:
        mt5 = self._pkg()
        ai = mt5.account_info()
        if ai is None:
            return None
        trade_mode = getattr(ai, "trade_mode", 0)
        mode_str = "demo" if trade_mode == 0 else "contest" if trade_mode == 1 else "real"
        margin_mode = getattr(ai, "margin_mode", 2)
        margin_str = "netting" if margin_mode in (0, 1) else "hedging"
        return {
            "login": str(getattr(ai, "login", "")),
            "company": str(getattr(ai, "company", "") or ""),
            "server": str(getattr(ai, "server", "") or ""),
            "name": str(getattr(ai, "name", "") or ""),
            "account_mode": mode_str,
            "margin_mode": margin_str,
            "currency": str(getattr(ai, "currency", "USD") or "USD"),
            "leverage": int(getattr(ai, "leverage", 0) or 0) or None,
            "fifo_close": bool(getattr(ai, "fifo_close", False)),
            "trade_allowed": bool(getattr(ai, "trade_allowed", False)),
            "investor_mode": not bool(getattr(ai, "trade_allowed", True)),
            "balance_cents": _to_cents(getattr(ai, "balance", 0.0)),
            "equity_cents": _to_cents(getattr(ai, "equity", 0.0)),
            "credit_cents": _to_cents(getattr(ai, "credit", 0.0)),
            "floating_pnl_cents": _to_cents(getattr(ai, "profit", 0.0)),
            "margin_used_cents": _to_cents(getattr(ai, "margin", 0.0)),
            "free_margin_cents": _to_cents(getattr(ai, "margin_free", 0.0)),
            "margin_level_pct": float(getattr(ai, "margin_level", 0.0) or 0.0),
            "margin_initial_cents": _to_cents(getattr(ai, "margin_initial", 0.0)),
            "margin_maintenance_cents": _to_cents(getattr(ai, "margin_maintenance", 0.0)),
        }

    def positions_get(self) -> List[Dict[str, Any]]:
        mt5 = self._pkg()
        rows = mt5.positions_get()
        if not rows:
            return []
        out: List[Dict[str, Any]] = []
        for p in rows:
            sl_val = getattr(p, "sl", 0.0)
            tp_val = getattr(p, "tp", 0.0)
            out.append(
                {
                    "positionId": str(getattr(p, "identifier", getattr(p, "ticket", ""))),
                    "ticket": str(getattr(p, "ticket", "")),
                    "symbol": str(getattr(p, "symbol", "")),
                    "direction": "long" if getattr(p, "type", 0) == 0 else "short",
                    "volumeInitial": _clean_num_str(getattr(p, "volume", 0.0)),
                    "volumeCurrent": _clean_num_str(getattr(p, "volume", 0.0)),
                    "openPrice": _clean_num_str(getattr(p, "price_open", 0.0)),
                    "currentPrice": _clean_num_str(getattr(p, "price_current", 0.0)),
                    "stopLoss": _clean_num_str(sl_val) if sl_val and float(sl_val) > 0 else None,
                    "takeProfit": _clean_num_str(tp_val) if tp_val and float(tp_val) > 0 else None,
                    "floatingPnlCents": _to_cents(getattr(p, "profit", 0.0)),
                    "swapCents": _to_cents(getattr(p, "swap", 0.0)),
                    "openTimeUtc": _ts_to_iso_utc(getattr(p, "time", 0)),
                    "magicNumber": str(getattr(p, "magic", "")),
                    "comment": str(getattr(p, "comment", "") or "") or None,
                }
            )
        return out

    def orders_get(self) -> List[Dict[str, Any]]:
        mt5 = self._pkg()
        rows = mt5.orders_get()
        if not rows:
            return []
        return [self._normalize_order(o, force_pending=True) for o in rows]

    def history_orders_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        mt5 = self._pkg()
        rows = mt5.history_orders_get(date_from, date_to)
        if not rows:
            return []
        return [self._normalize_order(o, force_pending=False) for o in rows]

    def history_deals_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        mt5 = self._pkg()
        rows = mt5.history_deals_get(date_from, date_to)
        if not rows:
            return []
        out: List[Dict[str, Any]] = []
        for d in rows:
            d_type = _DEAL_TYPE_MAP.get(getattr(d, "type", -1), "other")
            d_entry = _DEAL_ENTRY_MAP.get(getattr(d, "entry", -1), "non_trading") if d_type in ("buy", "sell") else "non_trading"
            pos_id = getattr(d, "position_id", 0)
            ord_id = getattr(d, "order", 0)
            time_ms = getattr(d, "time_msc", None)
            raw_time_sec = getattr(d, "time", 0)
            exec_iso = (
                _iso_utc_z(datetime.fromtimestamp(float(time_ms) / 1000.0, tz=timezone.utc))
                if time_ms
                else _ts_to_iso_utc(raw_time_sec)
            )
            out.append(
                {
                    "dealTicket": str(getattr(d, "ticket", "")),
                    "orderTicket": str(ord_id) if ord_id else None,
                    "positionId": str(pos_id) if pos_id else None,
                    "symbol": str(getattr(d, "symbol", "") or "") or None,
                    "dealType": d_type,
                    "entryKind": d_entry,
                    "volume": _clean_num_str(getattr(d, "volume", 0.0)),
                    "price": _clean_num_str(getattr(d, "price", 0.0)),
                    "executionTimeUtc": exec_iso,
                    "executionTimeMs": int(time_ms) if time_ms else None,
                    "brokerSourceTimestampRaw": str(raw_time_sec),
                    "profitCents": _to_cents(getattr(d, "profit", 0.0)),
                    "commissionCents": _to_cents(getattr(d, "commission", 0.0)),
                    "swapCents": _to_cents(getattr(d, "swap", 0.0)),
                    "feeCents": _to_cents(getattr(d, "fee", 0.0)),
                    "magicNumber": str(getattr(d, "magic", "")),
                    "comment": str(getattr(d, "comment", "") or "") or None,
                    "reason": str(getattr(d, "reason", "")),
                    "externalId": str(getattr(d, "external_id", "") or "") or None,
                }
            )
        return out

    def symbol_info(self, symbol: str) -> Optional[Dict[str, Any]]:
        mt5 = self._pkg()
        s = mt5.symbol_info(symbol)
        if s is None:
            return None
        return {
            "brokerSymbol": str(getattr(s, "name", symbol)),
            "description": str(getattr(s, "description", "") or "") or None,
            "baseCurrency": str(getattr(s, "currency_base", "") or "") or None,
            "profitCurrency": str(getattr(s, "currency_profit", "") or "") or None,
            "marginCurrency": str(getattr(s, "currency_margin", "") or "") or None,
            "contractSize": _clean_num_str(getattr(s, "trade_contract_size", 1.0), "1"),
            "tickSize": _clean_num_str(getattr(s, "trade_tick_size", 0.0001), "0.0001"),
            "tickValue": _clean_num_str(getattr(s, "trade_tick_value", 0.0), "0"),
            "tickValueProfit": _clean_num_str(getattr(s, "trade_tick_value_profit", 0.0), "0"),
            "tickValueLoss": _clean_num_str(getattr(s, "trade_tick_value_loss", 0.0), "0"),
            "point": _clean_num_str(getattr(s, "point", 0.0001), "0.0001"),
            "digits": int(getattr(s, "digits", 5)),
            "volumeMin": _clean_num_str(getattr(s, "volume_min", 0.01), "0.01"),
            "volumeMax": _clean_num_str(getattr(s, "volume_max", 100.0), "100"),
            "volumeStep": _clean_num_str(getattr(s, "volume_step", 0.01), "0.01"),
            "calcMode": str(getattr(s, "trade_calc_mode", "")),
            "tradeMode": str(getattr(s, "trade_mode", "")),
            "marginInitial": str(getattr(s, "margin_initial", 0.0)),
            "marginMaintenance": str(getattr(s, "margin_maintenance", 0.0)),
        }

    def symbol_info_tick(self, symbol: str) -> Optional[Dict[str, Any]]:
        mt5 = self._pkg()
        t = mt5.symbol_info_tick(symbol)
        if t is None:
            return None
        return {
            "symbol": symbol,
            "bid": float(getattr(t, "bid", 0.0)),
            "ask": float(getattr(t, "ask", 0.0)),
            "last": float(getattr(t, "last", 0.0)),
            "timeUtc": _ts_to_iso_utc(getattr(t, "time", 0)),
        }

    def _normalize_order(self, o: Any, force_pending: bool) -> Dict[str, Any]:
        otype = _ORDER_TYPE_MAP.get(getattr(o, "type", -1), "buy")
        state = _ORDER_STATE_MAP.get(getattr(o, "state", -1), "placed")
        is_pending = force_pending or otype in (
            "buy_limit",
            "sell_limit",
            "buy_stop",
            "sell_stop",
            "buy_stop_limit",
            "sell_stop_limit",
        )
        side = "buy" if otype.startswith("buy") else "sell"
        sl_val = getattr(o, "sl", 0.0)
        tp_val = getattr(o, "tp", 0.0)
        vol_init = float(getattr(o, "volume_initial", 0.0) or 0.0)
        vol_cur = float(getattr(o, "volume_current", 0.0) or 0.0)
        return {
            "orderTicket": str(getattr(o, "ticket", "")),
            "positionId": str(getattr(o, "position_id", "") or "") or None,
            "symbol": str(getattr(o, "symbol", "")),
            "orderType": otype,
            "side": side,
            "isPending": is_pending and state in ("started", "placed", "partial"),
            "state": state,
            "volumeInitial": _clean_num_str(vol_init),
            "volumeCurrent": _clean_num_str(vol_cur),
            "volumeFilled": _clean_num_str(max(0.0, round(vol_init - vol_cur, 8))),
            "priceOpen": _clean_num_str(getattr(o, "price_open", 0.0)),
            "priceCurrent": _clean_num_str(getattr(o, "price_current", 0.0)),
            "priceStopLimit": _clean_num_str(getattr(o, "price_stoplimit", 0.0)) if getattr(o, "price_stoplimit", 0.0) else None,
            "stopLoss": _clean_num_str(sl_val) if sl_val and float(sl_val) > 0 else None,
            "takeProfit": _clean_num_str(tp_val) if tp_val and float(tp_val) > 0 else None,
            "timeSetupUtc": _ts_to_iso_utc(getattr(o, "time_setup", 0)),
            "timeExpirationUtc": _ts_to_iso_utc(getattr(o, "time_expiration", 0)),
            "timeDoneUtc": _ts_to_iso_utc(getattr(o, "time_done", 0)),
            "brokerSourceTimestampRaw": str(getattr(o, "time_setup", 0)),
            "magicNumber": str(getattr(o, "magic", "")),
            "comment": str(getattr(o, "comment", "") or "") or None,
            "reason": str(getattr(o, "reason", "")),
        }


class SimulatedMt5Adapter(Mt5TerminalAdapter):
    """
    Deterministic in-memory MT5 terminal fixture used for automated testing
    and read-only integration testing without a live broker terminal.
    """

    def __init__(self, scenario_data: Optional[Dict[str, Any]] = None) -> None:
        self.data = scenario_data or {}
        self.initialized = False
        self.init_error: Tuple[int, str] = (0, "OK")
        self.shutdown_called = False
        self.terminal_path_used: Optional[str] = None

    def initialize(self, terminal_path: Optional[str] = None) -> bool:
        if self.data.get("fail_init"):
            self.init_error = (-10003, "MT5 terminal initialization failed (simulated)")
            return False
        self.terminal_path_used = terminal_path or self.data.get("terminal", {}).get("path")
        self.initialized = True
        return True

    def shutdown(self) -> None:
        self.initialized = False
        self.shutdown_called = True

    def last_error(self) -> Tuple[int, str]:
        return self.init_error

    def version(self) -> Optional[Tuple[int, int, str]]:
        if not self.initialized:
            return None
        return (500, 4620, "04 Oct 2026")

    def terminal_info(self) -> Optional[Dict[str, Any]]:
        if not self.initialized:
            return None
        return dict(self.data.get("terminal", {"path": self.terminal_path_used or "", "connected": True}))

    def account_info(self) -> Optional[Dict[str, Any]]:
        if not self.initialized:
            return None
        return dict(self.data["account"]) if self.data.get("account") else None

    def positions_get(self) -> List[Dict[str, Any]]:
        if not self.initialized:
            return []
        return [dict(p) for p in self.data.get("positions", [])]

    def orders_get(self) -> List[Dict[str, Any]]:
        if not self.initialized:
            return []
        return [dict(o) for o in self.data.get("pending_orders", [])]

    def history_orders_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        if not self.initialized:
            return []
        res = []
        for o in self.data.get("historical_orders", []):
            ts = datetime.fromisoformat(o["timeSetupUtc"].replace("Z", "+00:00"))
            if date_from <= ts <= date_to:
                res.append(dict(o))
        return res

    def history_deals_get(self, date_from: datetime, date_to: datetime) -> List[Dict[str, Any]]:
        if not self.initialized:
            return []
        res = []
        for d in self.data.get("deals", []):
            ts = datetime.fromisoformat(d["executionTimeUtc"].replace("Z", "+00:00"))
            if date_from <= ts <= date_to:
                res.append(dict(d))
        return res

    def symbol_info(self, symbol: str) -> Optional[Dict[str, Any]]:
        if not self.initialized:
            return None
        specs = self.data.get("symbols", {})
        return dict(specs[symbol]) if symbol in specs else None

    def symbol_info_tick(self, symbol: str) -> Optional[Dict[str, Any]]:
        if not self.initialized:
            return None
        ticks = self.data.get("ticks", {})
        return dict(ticks[symbol]) if symbol in ticks else None
