package handlers

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // store timezones must work in minimal container images
)

const isoDate = "2006-01-02"

func padNumber(n int64) string { return fmt.Sprintf("%05d", n) }

// businessDate is the store's calendar day. With a store timezone configured
// the server decides it; otherwise the till's date is accepted only if it is
// plausible for some timezone.
func businessDate(timezone, clientDate string, now time.Time) (time.Time, error) {
	if timezone != "" {
		loc, err := time.LoadLocation(timezone)
		if err != nil {
			return time.Time{}, fmt.Errorf("store timezone %q is not recognised", timezone)
		}
		y, m, d := now.In(loc).Date()
		return time.Date(y, m, d, 0, 0, 0, 0, time.UTC), nil
	}
	today := now.UTC().Truncate(24 * time.Hour)
	if clientDate == "" {
		return today, nil
	}
	day, err := time.Parse(isoDate, clientDate)
	if err != nil {
		return time.Time{}, fmt.Errorf("date must be YYYY-MM-DD")
	}
	if diff := day.Sub(today); diff > 48*time.Hour || diff < -48*time.Hour {
		return time.Time{}, fmt.Errorf("till date %s does not match the server date; check the clock or set the store timezone", clientDate)
	}
	return day, nil
}

// monthYear matches the expiry as printed on packs (04/27, 4-2027), which the
// invoice scanner of 1.6.x stored unchanged.
var monthYear = regexp.MustCompile(`^(0?[1-9]|1[0-2])\s*[/-]\s*(\d{2}|\d{4})$`)

var noExpiry = regexp.MustCompile(`(?i)^(-*|n/?a)$`)

// normalizeExpiry returns YYYY-MM or YYYY-MM-DD. A placeholder without digits
// ("", "N/A") means unknown and becomes empty. ok is false for any other text
// that cannot be read as a date.
func normalizeExpiry(expiry string) (string, bool) {
	s := strings.TrimSpace(expiry)
	if noExpiry.MatchString(s) {
		return "", true
	}
	if m := monthYear.FindStringSubmatch(s); m != nil {
		month, _ := strconv.Atoi(m[1])
		year, _ := strconv.Atoi(m[2])
		if len(m[2]) == 2 {
			year += 2000
		}
		return fmt.Sprintf("%04d-%02d", year, month), true
	}
	for _, layout := range []string{isoDate, "2006-01"} {
		if _, err := time.Parse(layout, s); err == nil {
			return s, true
		}
	}
	return s, false
}

// lastUsableDay reads an expiry: a month is usable to its last day. ok is false
// when no valid expiry is recorded.
func lastUsableDay(expiry string) (day time.Time, ok bool) {
	s, _ := normalizeExpiry(expiry)
	if d, err := time.Parse(isoDate, s); err == nil {
		return d, true
	}
	if d, err := time.Parse("2006-01", s); err == nil {
		return d.AddDate(0, 1, -1), true
	}
	return time.Time{}, false
}

func isExpired(expiry string, on time.Time) bool {
	last, ok := lastUsableDay(expiry)
	return ok && on.After(last)
}

// unreadableExpiry is true when something that looks like a date is recorded
// but cannot be read, so the stock cannot be shown to be in date.
func unreadableExpiry(expiry string) bool {
	_, ok := normalizeExpiry(expiry)
	return !ok
}
