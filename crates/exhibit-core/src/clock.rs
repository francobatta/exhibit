//! The owner's local time, as facts for a curator: the date and hour with the UTC offset, the day
//! of the week and the time zone's name. Exhibit draws no conclusion from them (no part of the
//! day, no season, no weekend): the agent reads them and decides what fits.

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LocalTime {
    /// "2026-12-08T21:14-03:00".
    pub now: String,
    /// "Tuesday".
    pub weekday: &'static str,
    /// The system's name for the time zone ("Argentina Standard Time"); `None` when unknown.
    pub time_zone: Option<String>,
    /// Unix seconds, to compute an `until` from.
    pub unix: i64,
}

const WEEKDAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// Year, month and day of `days` since 1970-01-01 (Howard Hinnant's `civil_from_days`).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// The local time at `unix` seconds, `offset_min` minutes east of UTC.
fn at(unix: i64, offset_min: i64, time_zone: Option<String>) -> LocalTime {
    let local = unix + offset_min * 60;
    let days = local.div_euclid(86_400);
    let secs = local.rem_euclid(86_400);
    let (y, m, d) = civil(days);
    let sign = if offset_min < 0 { '-' } else { '+' };
    let off = offset_min.abs();
    LocalTime {
        now: format!(
            "{y:04}-{m:02}-{d:02}T{:02}:{:02}{sign}{:02}:{:02}",
            secs / 3600,
            secs % 3600 / 60,
            off / 60,
            off % 60
        ),
        // 1970-01-01 was a Thursday.
        weekday: WEEKDAYS[(days + 4).rem_euclid(7) as usize],
        time_zone,
        unix,
    }
}

/// The owner's local time now.
pub fn local_now() -> LocalTime {
    let unix = crate::db::now();
    let (offset, zone) = zone();
    at(unix, offset, zone)
}

/// Minutes east of UTC now, and the time zone's name.
#[cfg(windows)]
fn zone() -> (i64, Option<String>) {
    use windows_sys::Win32::System::Time::{
        DYNAMIC_TIME_ZONE_INFORMATION, GetDynamicTimeZoneInformation,
    };
    // SAFETY: the struct is plain data, filled in by the call.
    let mut info: DYNAMIC_TIME_ZONE_INFORMATION = unsafe { std::mem::zeroed() };
    let which = unsafe { GetDynamicTimeZoneInformation(&mut info) };
    // TIME_ZONE_ID_DAYLIGHT is 2; TIME_ZONE_ID_INVALID is u32::MAX.
    if which == u32::MAX {
        return (0, None);
    }
    let bias = info.Bias
        + if which == 2 {
            info.DaylightBias
        } else {
            info.StandardBias
        };
    let name = &info.TimeZoneKeyName;
    let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
    let name = String::from_utf16_lossy(&name[..len]);
    (
        -i64::from(bias),
        Some(name).filter(|n| !n.trim().is_empty()),
    )
}

#[cfg(not(windows))]
fn zone() -> (i64, Option<String>) {
    (0, std::env::var("TZ").ok().filter(|z| !z.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_local_date_hour_and_weekday() {
        // 2026-12-09T00:14Z is Tuesday 21:14 three hours west.
        let t = at(1_796_775_240, -180, Some("Argentina Standard Time".into()));
        assert_eq!(t.now, "2026-12-08T21:14-03:00");
        assert_eq!(t.weekday, "Tuesday");
        let t = at(0, 330, None);
        assert_eq!(
            (t.now.as_str(), t.weekday),
            ("1970-01-01T05:30+05:30", "Thursday")
        );
        assert_eq!(civil(-1), (1969, 12, 31));
        assert_eq!(civil(11_016), (2000, 2, 29));
    }
}
