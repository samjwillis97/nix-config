package pipeline

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/caldav"
)

// calendarAdapter implements Calendar over a CalDAV collection.
type calendarAdapter struct {
	client     *caldav.Client
	collection caldav.Collection
}

var _ Calendar = (*calendarAdapter)(nil)

// NewCalendar adapts a CalDAV client and event collection to the Calendar
// interface. Object URLs are <collection>/<uid>.ics, matching caldav.Client.Put.
func NewCalendar(c *caldav.Client, col caldav.Collection) Calendar {
	return &calendarAdapter{client: c, collection: col}
}

func (a *calendarAdapter) PutEvent(ctx context.Context, e caldav.Event, ifMatch string) (string, string, error) {
	if a == nil || a.client == nil {
		return "", "", errors.New("pipeline: calendar client is not configured")
	}
	if strings.TrimSpace(e.UID) == "" {
		return "", "", errors.New("pipeline: calendar event UID is empty")
	}
	etag, err := a.client.Put(ctx, a.collection, e.UID, caldav.BuildEvent(e), ifMatch)
	if err != nil {
		return "", "", err
	}
	href := strings.TrimSuffix(a.collection.Href, "/") + "/" + url.PathEscape(e.UID) + ".ics"
	return href, etag, nil
}
