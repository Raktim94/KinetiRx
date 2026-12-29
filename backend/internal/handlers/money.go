package handlers

import (
	"math"
	"strings"
)

// Money is computed in integer minor units so totals never drift. The number
// of decimals follows ISO 4217 for the configured currency.
var zeroDecimalCurrencies = map[string]bool{"BIF": true, "CLP": true, "DJF": true, "GNF": true, "ISK": true,
	"JPY": true, "KMF": true, "KRW": true, "PYG": true, "RWF": true, "UGX": true, "VND": true, "VUV": true,
	"XAF": true, "XOF": true, "XPF": true}
var threeDecimalCurrencies = map[string]bool{"BHD": true, "IQD": true, "JOD": true, "KWD": true, "LYD": true,
	"OMR": true, "TND": true}

// money converts between decimal amounts and minor units of one currency.
type money struct{ scale float64 }

func moneyFor(currency string) money {
	code := strings.ToUpper(strings.TrimSpace(currency))
	switch {
	case zeroDecimalCurrencies[code]:
		return money{1}
	case threeDecimalCurrencies[code]:
		return money{1000}
	}
	return money{100} // also covers legacy records that stored only a symbol
}

func (m money) minor(v float64) int64   { return int64(math.Round(v * m.scale)) }
func (m money) decimal(v int64) float64 { return float64(v) / m.scale }

// share returns round(total*part/whole). Taking the difference of two
// cumulative shares splits an amount so the pieces always add up exactly.
func share(total int64, part, whole float64) int64 {
	if whole == 0 {
		return 0
	}
	return int64(math.Round(float64(total) * part / whole))
}
