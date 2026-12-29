package handlers

import (
	"fmt"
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

// lastUsableDay reads an expiry of the form YYYY-MM (usable to the end of the
// month) or YYYY-MM-DD. ok is false when no valid expiry is recorded.
func lastUsableDay(expiry string) (day time.Time, ok bool) {
	if d, err := time.Parse(isoDate, expiry); err == nil {
		return d, true
	}
	if d, err := time.Parse("2006-01", expiry); err == nil {
		return d.AddDate(0, 1, -1), true
	}
	return time.Time{}, false
}

func isExpired(expiry string, on time.Time) bool {
	last, ok := lastUsableDay(expiry)
	return ok && on.After(last)
}
