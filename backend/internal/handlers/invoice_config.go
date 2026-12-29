package handlers

import (
	"errors"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"kinetirx/backend/internal/httpx"
	"kinetirx/backend/internal/models"
)

type invoiceConfigInput struct {
	Name                  string  `json:"name" binding:"required"`
	StoreName             *string `json:"storeName"`
	Subtitle              *string `json:"subtitle"`
	Dl                    string  `json:"dl"`
	Gst                   string  `json:"gst"`
	Phone                 string  `json:"phone"`
	WaGroup               string  `json:"waGroup"`
	Addr                  string  `json:"addr"`
	Terms                 string  `json:"terms"`
	LogoUrl               *string `json:"logoUrl"`
	RetentionMonths       *int    `json:"retentionMonths"`
	RetentionPolicyNotice *string `json:"retentionPolicyNotice"`
	AutoPurgeOldInvoices  bool    `json:"autoPurgeOldInvoices"`
	LastPurgeDate         *string `json:"lastPurgeDate"`
	Director              *string `json:"director"`
	Pharmacist            *string `json:"pharmacist"`
	Currency              *string `json:"currency"`
	PrinterType           *string `json:"printerType"`
	HeaderTheme           *string `json:"headerTheme"`
	// Region and tax settings. Omitted fields keep their stored values.
	Country             *string  `json:"country" binding:"omitempty,max=2"`
	Locale              *string  `json:"locale" binding:"omitempty,max=35"`
	Timezone            *string  `json:"timezone" binding:"omitempty,max=60"`
	PricesIncludeTax    *bool    `json:"pricesIncludeTax"`
	TaxLabel            *string  `json:"taxLabel" binding:"omitempty,max=20"`
	ExpiryWarningDays   *int     `json:"expiryWarningDays" binding:"omitempty,gte=0,lte=1095"`
	DefaultReorderPoint *float64 `json:"defaultReorderPoint" binding:"omitempty,gte=0"`
}

const invoiceConfigColumns = `name, store_name, subtitle, dl, gst, phone, wa_group, addr, terms, logo_url,
	retention_months, retention_policy_notice, auto_purge_old_invoices, last_purge_date, director, pharmacist,
	currency, printer_type, header_theme, country, locale, timezone, prices_include_tax, tax_label, expiry_warning_days,
	default_reorder_point, updated_at`

// GetInvoiceConfig handles GET /api/invoice-config. Singleton-per-org record;
// returns sensible defaults if not yet configured rather than 404.
func (d *Deps) GetInvoiceConfig(c *gin.Context) {
	row := d.DB.QueryRow(c.Request.Context(), `SELECT `+invoiceConfigColumns+` FROM invoice_config WHERE id = true`)
	var cfg models.InvoiceConfig
	err := row.Scan(&cfg.Name, &cfg.StoreName, &cfg.Subtitle, &cfg.Dl, &cfg.Gst, &cfg.Phone, &cfg.WaGroup, &cfg.Addr,
		&cfg.Terms, &cfg.LogoUrl, &cfg.RetentionMonths, &cfg.RetentionPolicyNotice, &cfg.AutoPurgeOldInvoices,
		&cfg.LastPurgeDate, &cfg.Director, &cfg.Pharmacist, &cfg.Currency, &cfg.PrinterType, &cfg.HeaderTheme, &cfg.Country, &cfg.Locale, &cfg.Timezone,
		&cfg.PricesIncludeTax, &cfg.TaxLabel, &cfg.ExpiryWarningDays, &cfg.DefaultReorderPoint, &cfg.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.OK(c, models.InvoiceConfig{AutoPurgeOldInvoices: true, PricesIncludeTax: true, ExpiryWarningDays: 90, DefaultReorderPoint: 10})
		return
	}
	if err != nil {
		httpx.Internal(c, "Failed to load invoice config")
		return
	}
	httpx.OK(c, cfg)
}

// PutInvoiceConfig handles PUT /api/invoice-config — upserts the singleton config row.
func (d *Deps) PutInvoiceConfig(c *gin.Context) {
	var in invoiceConfigInput
	if err := c.ShouldBindJSON(&in); err != nil {
		httpx.BadRequest(c, "Invalid invoice config payload: "+err.Error())
		return
	}

	if in.Timezone != nil && *in.Timezone != "" {
		if _, err := time.LoadLocation(*in.Timezone); err != nil {
			httpx.BadRequest(c, "Unknown timezone; use an IANA name such as Asia/Kolkata")
			return
		}
	}

	const q = `
		INSERT INTO invoice_config (id, name, store_name, subtitle, dl, gst, phone, wa_group, addr, terms, logo_url,
			retention_months, retention_policy_notice, auto_purge_old_invoices, last_purge_date, director, pharmacist,
			currency, printer_type, header_theme, country, locale, timezone, prices_include_tax, tax_label,
			expiry_warning_days, default_reorder_point, updated_at)
		VALUES (true, $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, COALESCE($20,''), COALESCE($21,''), COALESCE($22,''), COALESCE($23,true),
			COALESCE($24,''), COALESCE($25,90), COALESCE($26,10), now())
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name, store_name = EXCLUDED.store_name, subtitle = EXCLUDED.subtitle, dl = EXCLUDED.dl,
			gst = EXCLUDED.gst, phone = EXCLUDED.phone, wa_group = EXCLUDED.wa_group, addr = EXCLUDED.addr,
			terms = EXCLUDED.terms, logo_url = EXCLUDED.logo_url, retention_months = EXCLUDED.retention_months,
			retention_policy_notice = EXCLUDED.retention_policy_notice,
			auto_purge_old_invoices = EXCLUDED.auto_purge_old_invoices, last_purge_date = EXCLUDED.last_purge_date,
			director = EXCLUDED.director, pharmacist = EXCLUDED.pharmacist, currency = EXCLUDED.currency,
			printer_type = EXCLUDED.printer_type, header_theme = EXCLUDED.header_theme,
			country = COALESCE($20, invoice_config.country), locale = COALESCE($21, invoice_config.locale),
			timezone = COALESCE($22, invoice_config.timezone),
			prices_include_tax = COALESCE($23, invoice_config.prices_include_tax),
			tax_label = COALESCE($24, invoice_config.tax_label),
			expiry_warning_days = COALESCE($25, invoice_config.expiry_warning_days),
			default_reorder_point = COALESCE($26, invoice_config.default_reorder_point), updated_at = now()
		RETURNING ` + invoiceConfigColumns

	row := d.DB.QueryRow(c.Request.Context(), q, in.Name, in.StoreName, in.Subtitle, in.Dl, in.Gst, in.Phone,
		in.WaGroup, in.Addr, in.Terms, in.LogoUrl, in.RetentionMonths, in.RetentionPolicyNotice,
		in.AutoPurgeOldInvoices, in.LastPurgeDate, in.Director, in.Pharmacist, in.Currency, in.PrinterType, in.HeaderTheme,
		in.Country, in.Locale, in.Timezone, in.PricesIncludeTax, in.TaxLabel, in.ExpiryWarningDays, in.DefaultReorderPoint)
	var cfg models.InvoiceConfig
	err := row.Scan(&cfg.Name, &cfg.StoreName, &cfg.Subtitle, &cfg.Dl, &cfg.Gst, &cfg.Phone, &cfg.WaGroup, &cfg.Addr,
		&cfg.Terms, &cfg.LogoUrl, &cfg.RetentionMonths, &cfg.RetentionPolicyNotice, &cfg.AutoPurgeOldInvoices,
		&cfg.LastPurgeDate, &cfg.Director, &cfg.Pharmacist, &cfg.Currency, &cfg.PrinterType, &cfg.HeaderTheme, &cfg.Country, &cfg.Locale, &cfg.Timezone,
		&cfg.PricesIncludeTax, &cfg.TaxLabel, &cfg.ExpiryWarningDays, &cfg.DefaultReorderPoint, &cfg.UpdatedAt)
	if err != nil {
		httpx.Internal(c, "Failed to save invoice config")
		return
	}
	httpx.OK(c, cfg)
}
