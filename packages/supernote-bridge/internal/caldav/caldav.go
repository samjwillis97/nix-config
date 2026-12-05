// Package caldav implements the small subset of CalDAV that
// supernote-bridge needs: calendar discovery, calendar collection
// management, and calendar object reads and writes.
//
// Request bodies are written as plain XML with explicit DAV: and
// urn:ietf:params:xml:ns:caldav namespace prefixes because Cyrus (Fastmail)
// is strict about request XML. Responses are parsed with encoding/xml, which
// accepts any prefix as long as the namespace URI is correct.
package caldav

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	xmlHeader = `<?xml version="1.0" encoding="utf-8"?>` + "\n"

	// maxResponseBody bounds XML responses such as a large calendar-query
	// result. It is deliberately generous; normal CalDAV responses are small.
	maxResponseBody = 64 << 20
	// maxObjectBody bounds a single GET response.
	maxObjectBody = 16 << 20

	maxRedirects = 5
)

var (
	// ErrNotFound reports a missing collection or calendar object.
	ErrNotFound = errors.New("caldav: not found")
	// ErrPreconditionFailed reports a failed If-Match or If-None-Match check.
	ErrPreconditionFailed = errors.New("caldav: precondition failed")
)

// Client is a CalDAV client for one account. It is safe for concurrent use
// when the supplied http.Client is.
type Client struct {
	base       *url.URL
	baseErr    error
	username   string
	password   string
	httpClient *http.Client
}

// Collection is a calendar collection, such as an event calendar or a task
// list. Href is an absolute path on the CalDAV server.
type Collection struct {
	Href       string
	Name       string
	Components []string
}

// Object is one calendar object resource. Data is raw iCalendar text.
type Object struct {
	Href string
	ETag string
	Data string
}

// NewClient creates a client for baseURL, authenticating with username and
// password using HTTP basic auth. A nil httpClient uses a client with a 30
// second timeout. Redirects are followed only within the same origin, and
// request methods are preserved across them, so a PROPFIND to
// /.well-known/caldav still works when the server redirects it to a context
// path. Credentials are never sent to another host.
func NewClient(baseURL, username, password string, httpClient *http.Client) *Client {
	c := &Client{username: username, password: password}

	u, err := url.Parse(strings.TrimSpace(baseURL))
	switch {
	case err != nil:
		c.baseErr = fmt.Errorf("caldav: invalid base URL: %w", err)
	case u.Scheme != "http" && u.Scheme != "https":
		c.baseErr = fmt.Errorf("caldav: base URL must use http or https, got %q", u.Scheme)
	case u.Host == "":
		c.baseErr = errors.New("caldav: base URL has no host")
	default:
		u.User = nil
		u.Fragment = ""
		u.Path = strings.TrimSuffix(u.Path, "/")
		u.RawPath = ""
		c.base = u
	}
	c.baseErr = c.redact(c.baseErr)

	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	// Work on a copy so the caller's redirect policy and other settings are
	// untouched. Redirects are handled in do, where the method can be kept.
	clone := *httpClient
	clone.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	c.httpClient = &clone
	return c
}

// CalendarHome discovers the current user's calendar home collection. It
// performs a depth-0 PROPFIND for DAV:current-user-principal and then a
// depth-0 PROPFIND on that principal for CALDAV:calendar-home-set.
func (c *Client) CalendarHome(ctx context.Context) (string, error) {
	principal, err := c.principalHref(ctx)
	if err != nil {
		return "", err
	}

	resp, err := c.do(ctx, "PROPFIND", principal, []byte(propfindHomeSetBody), xmlHeaders("0"))
	if err != nil {
		return "", err
	}
	if err := c.checkMultiStatus(resp, "PROPFIND", principal); err != nil {
		return "", err
	}
	var ms multistatus
	if err := readXML(resp, &ms); err != nil {
		return "", err
	}
	prop, ok := firstOKProp(ms)
	if !ok || prop.CalendarHomeSet == nil || strings.TrimSpace(prop.CalendarHomeSet.Href) == "" {
		return "", fmt.Errorf("caldav: principal %s has no calendar-home-set", principal)
	}
	home, err := c.absolute(prop.CalendarHomeSet.Href, responseURL(resp))
	if err != nil {
		return "", err
	}
	return hrefPath(home), nil
}

func (c *Client) principalHref(ctx context.Context) (string, error) {
	// RFC 6764 discovery starts at /.well-known/caldav, but many servers
	// (including Fastmail) answer current-user-principal at the service root.
	// Try the configured URL first and fall back to the well-known path.
	targets := []string{""}
	if c.base != nil && (c.base.Path == "" || c.base.Path == "/") {
		targets = append(targets, "/.well-known/caldav")
	}

	var lastErr error
	for _, target := range targets {
		resp, err := c.do(ctx, "PROPFIND", target, []byte(propfindPrincipalBody), xmlHeaders("0"))
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode != http.StatusMultiStatus && resp.StatusCode != http.StatusOK {
			code := resp.StatusCode
			closeBody(resp)
			lastErr = fmt.Errorf("caldav: PROPFIND %s: unexpected HTTP status %d", targetLabel(target), code)
			continue
		}
		var ms multistatus
		if err := readXML(resp, &ms); err != nil {
			lastErr = err
			continue
		}
		prop, ok := firstOKProp(ms)
		if !ok || prop.CurrentUserPrincipal == nil || strings.TrimSpace(prop.CurrentUserPrincipal.Href) == "" {
			lastErr = fmt.Errorf("caldav: PROPFIND %s: response has no current-user-principal", targetLabel(target))
			continue
		}
		principal, err := c.absolute(prop.CurrentUserPrincipal.Href, responseURL(resp))
		if err != nil {
			return "", err
		}
		return hrefPath(principal), nil
	}
	if lastErr == nil {
		lastErr = errors.New("caldav: could not discover the current user principal")
	}
	return "", lastErr
}

// ListCollections returns the calendar collections in the user's calendar
// home. Non-calendar collections, such as address books, are omitted.
func (c *Client) ListCollections(ctx context.Context) ([]Collection, error) {
	home, err := c.CalendarHome(ctx)
	if err != nil {
		return nil, err
	}
	return c.listCollections(ctx, home)
}

func (c *Client) listCollections(ctx context.Context, home string) ([]Collection, error) {
	resp, err := c.do(ctx, "PROPFIND", home, []byte(propfindCollectionsBody), xmlHeaders("1"))
	if err != nil {
		return nil, err
	}
	if err := c.checkMultiStatus(resp, "PROPFIND", home); err != nil {
		return nil, err
	}
	var ms multistatus
	if err := readXML(resp, &ms); err != nil {
		return nil, err
	}

	base := responseURL(resp)
	var collections []Collection
	for _, r := range ms.Responses {
		prop, ok := responseProp(r)
		if !ok || prop.ResourceType == nil || prop.ResourceType.Calendar == nil {
			continue
		}
		href, err := c.absolute(r.Href, base)
		if err != nil {
			return nil, err
		}
		name := ""
		if prop.DisplayName != nil {
			name = strings.TrimSpace(*prop.DisplayName)
		}
		collections = append(collections, Collection{
			Href:       hrefPath(href),
			Name:       name,
			Components: componentNames(prop.ComponentSet),
		})
	}
	return collections, nil
}

// EnsureCollection returns the calendar collection whose display name is
// name and whose supported component set matches components. An existing
// collection that advertises no component set accepts every component and is
// reused; otherwise the sets must be equal. When no such collection exists it
// creates one with MKCALENDAR. It is idempotent: an existing collection
// reported by MKCALENDAR (405 per RFC 4791, 409 in Radicale) is resolved by
// listing the home again. A collection with the same name but a different
// component set is not reused.
func (c *Client) EnsureCollection(ctx context.Context, name string, components []string) (Collection, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Collection{}, errors.New("caldav: collection name is empty")
	}
	wanted := normalizeComponents(components)
	if len(wanted) == 0 {
		return Collection{}, errors.New("caldav: collection component list is empty")
	}

	home, err := c.CalendarHome(ctx)
	if err != nil {
		return Collection{}, err
	}
	existing, err := c.listCollections(ctx, home)
	if err != nil {
		return Collection{}, err
	}
	if col, ok := findCollection(existing, name, wanted); ok {
		return col, nil
	}

	// Fastmail (Cyrus) answers 400 to MKCALENDAR when the path segment is the
	// display name, so name the collection with a UUID-shaped id like other
	// CalDAV clients do. The id is derived from the name, so it is stable.
	href := strings.TrimSuffix(home, "/") + "/" + collectionID(name) + "/"
	resp, err := c.do(ctx, "MKCALENDAR", href, []byte(mkcalendarBody(name, wanted)), xmlHeaders(""))
	if err != nil {
		return Collection{}, err
	}

	switch resp.StatusCode {
	case http.StatusCreated, http.StatusOK:
		location := strings.TrimSpace(resp.Header.Get("Location"))
		created := href
		base := responseURL(resp)
		closeBody(resp)
		if location != "" {
			u, err := c.absolute(location, base)
			if err != nil {
				return Collection{}, err
			}
			created = hrefPath(u)
		}
		return Collection{Href: created, Name: name, Components: wanted}, nil
	case http.StatusMethodNotAllowed, http.StatusConflict:
		// The collection appeared between our listing and MKCALENDAR.
		// RFC 4791 specifies 405; Radicale uses 409.
		code := resp.StatusCode
		closeBody(resp)
		existing, err = c.listCollections(ctx, home)
		if err != nil {
			return Collection{}, err
		}
		if col, ok := findCollection(existing, name, wanted); ok {
			return col, nil
		}
		return Collection{}, fmt.Errorf("caldav: MKCALENDAR %s: collection could not be created (HTTP %d) and no matching collection exists", href, code)
	default:
		code := resp.StatusCode
		detail := bodySnippet(resp)
		closeBody(resp)
		return Collection{}, c.redact(fmt.Errorf("caldav: MKCALENDAR %s: unexpected HTTP status %d%s", href, code, detail))
	}
}

// List returns every object in col that has the collection's component type.
// When Components has several entries, the first is used as the filter; an
// empty Components selects every component. The query asks for the object's
// ETag and raw calendar data.
func (c *Client) List(ctx context.Context, col Collection) ([]Object, error) {
	if strings.TrimSpace(col.Href) == "" {
		return nil, errors.New("caldav: collection has no href")
	}
	resp, err := c.do(ctx, "REPORT", col.Href, []byte(calendarQueryBody(col)), xmlHeaders("1"))
	if err != nil {
		return nil, err
	}
	if err := c.checkMultiStatus(resp, "REPORT", col.Href); err != nil {
		return nil, err
	}
	var ms multistatus
	if err := readXML(resp, &ms); err != nil {
		return nil, err
	}

	base := responseURL(resp)
	var objects []Object
	for _, r := range ms.Responses {
		prop, ok := responseProp(r)
		if !ok || prop.CalendarData == "" {
			continue
		}
		href, err := c.absolute(r.Href, base)
		if err != nil {
			return nil, err
		}
		objects = append(objects, Object{
			Href: hrefPath(href),
			ETag: cleanETag(prop.ETag),
			Data: prop.CalendarData,
		})
	}
	return objects, nil
}

// Get reads one calendar object by href.
func (c *Client) Get(ctx context.Context, href string) (Object, error) {
	u, err := c.resolve(href)
	if err != nil {
		return Object{}, err
	}
	resp, err := c.do(ctx, http.MethodGet, href, nil, map[string]string{"Accept": "text/calendar"})
	if err != nil {
		return Object{}, err
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		closeBody(resp)
		return Object{}, ErrNotFound
	default:
		code := resp.StatusCode
		closeBody(resp)
		return Object{}, fmt.Errorf("caldav: GET %s: unexpected HTTP status %d", hrefPath(u), code)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxObjectBody))
	etag := cleanETag(resp.Header.Get("ETag"))
	closeBody(resp)
	if err != nil {
		return Object{}, fmt.Errorf("caldav: read %s: %w", hrefPath(u), err)
	}
	return Object{Href: hrefPath(u), ETag: etag, Data: string(data)}, nil
}

// Put writes data to the object named by uid in col. The object URL is
// <col.Href>/<uid>.ics. An empty ifMatch creates the object only if it does
// not already exist (If-None-Match: *); a non-empty ifMatch requires the
// current ETag to match. A failed precondition yields ErrPreconditionFailed.
// When the server does not return an ETag, Put fetches it with HEAD, falling
// back to GET.
func (c *Client) Put(ctx context.Context, col Collection, uid, data, ifMatch string) (string, error) {
	uid = strings.TrimSpace(uid)
	if uid == "" {
		return "", errors.New("caldav: object UID is empty")
	}
	if strings.TrimSpace(col.Href) == "" {
		return "", errors.New("caldav: collection has no href")
	}
	href := strings.TrimSuffix(col.Href, "/") + "/" + url.PathEscape(uid) + ".ics"
	headers := map[string]string{"Content-Type": "text/calendar; charset=utf-8"}
	if ifMatch == "" {
		headers["If-None-Match"] = "*"
	} else {
		headers["If-Match"] = ifMatch
	}

	resp, err := c.do(ctx, http.MethodPut, href, []byte(data), headers)
	if err != nil {
		return "", err
	}
	switch resp.StatusCode {
	case http.StatusOK, http.StatusCreated, http.StatusNoContent:
		etag := cleanETag(resp.Header.Get("ETag"))
		closeBody(resp)
		if etag != "" {
			return etag, nil
		}
		return c.fetchETag(ctx, href)
	case http.StatusPreconditionFailed:
		closeBody(resp)
		return "", ErrPreconditionFailed
	case http.StatusNotFound:
		closeBody(resp)
		return "", ErrNotFound
	default:
		code := resp.StatusCode
		closeBody(resp)
		return "", fmt.Errorf("caldav: PUT %s: unexpected HTTP status %d", href, code)
	}
}

func (c *Client) fetchETag(ctx context.Context, href string) (string, error) {
	for _, method := range []string{http.MethodHead, http.MethodGet} {
		resp, err := c.do(ctx, method, href, nil, map[string]string{"Accept": "text/calendar"})
		if err != nil {
			return "", err
		}
		if resp.StatusCode == http.StatusOK {
			etag := cleanETag(resp.Header.Get("ETag"))
			closeBody(resp)
			if etag != "" {
				return etag, nil
			}
			continue
		}
		code := resp.StatusCode
		closeBody(resp)
		if method == http.MethodHead && (code == http.StatusMethodNotAllowed || code == http.StatusNotImplemented) {
			continue
		}
		return "", fmt.Errorf("caldav: %s %s: unexpected HTTP status %d while fetching the object ETag", method, href, code)
	}
	return "", nil
}

// Delete removes the calendar object at href. A missing object yields
// ErrNotFound.
func (c *Client) Delete(ctx context.Context, href, ifMatch string) error {
	u, err := c.resolve(href)
	if err != nil {
		return err
	}
	headers := map[string]string{}
	if ifMatch != "" {
		headers["If-Match"] = ifMatch
	}
	resp, err := c.do(ctx, http.MethodDelete, href, nil, headers)
	if err != nil {
		return err
	}
	switch resp.StatusCode {
	case http.StatusOK, http.StatusNoContent:
		closeBody(resp)
		return nil
	case http.StatusNotFound:
		closeBody(resp)
		return ErrNotFound
	case http.StatusPreconditionFailed:
		closeBody(resp)
		return ErrPreconditionFailed
	default:
		code := resp.StatusCode
		closeBody(resp)
		return fmt.Errorf("caldav: DELETE %s: unexpected HTTP status %d", hrefPath(u), code)
	}
}

// do sends one request, following same-origin redirects itself so that the
// HTTP method and body survive a redirect. Credentials are attached after
// the redirect target has been checked.
func (c *Client) do(ctx context.Context, method, ref string, body []byte, headers map[string]string) (*http.Response, error) {
	u, err := c.resolve(ref)
	if err != nil {
		return nil, err
	}
	for hop := 0; hop <= maxRedirects; hop++ {
		var reader io.Reader
		if body != nil {
			reader = bytes.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, u.String(), reader)
		if err != nil {
			return nil, c.redact(fmt.Errorf("caldav: build %s request: %w", method, err))
		}
		req.SetBasicAuth(c.username, c.password)
		req.Header.Set("Accept", "application/xml, text/xml, text/calendar")
		for name, value := range headers {
			req.Header.Set(name, value)
		}

		resp, err := c.httpClient.Do(req)
		if err != nil {
			return nil, c.redact(fmt.Errorf("caldav: %s %s: %w", method, u.Redacted(), err))
		}
		if !isRedirect(resp.StatusCode) {
			return resp, nil
		}

		location := strings.TrimSpace(resp.Header.Get("Location"))
		closeBody(resp)
		if location == "" {
			return nil, fmt.Errorf("caldav: %s %s: redirect without a Location header", method, u.Redacted())
		}
		next, err := u.Parse(location)
		if err != nil {
			return nil, fmt.Errorf("caldav: %s %s: invalid redirect Location: %w", method, u.Redacted(), err)
		}
		next.User = nil
		next.Fragment = ""
		if !sameOrigin(next, c.base) {
			return nil, fmt.Errorf("caldav: refusing redirect from %s to another origin (%s://%s)", u.Redacted(), next.Scheme, next.Host)
		}
		u = next
	}
	return nil, fmt.Errorf("caldav: %s %s: too many redirects", method, u.Redacted())
}

func (c *Client) resolve(ref string) (*url.URL, error) {
	return c.absolute(ref, c.base)
}

// absolute resolves ref against base and refuses to leave the configured
// origin, so the account credentials never travel to another host.
func (c *Client) absolute(ref string, base *url.URL) (*url.URL, error) {
	if c.baseErr != nil {
		return nil, c.baseErr
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		u := *c.base
		return &u, nil
	}
	rel, err := url.Parse(ref)
	if err != nil {
		return nil, fmt.Errorf("caldav: invalid URL %q: %w", ref, err)
	}
	if base == nil {
		base = c.base
	}
	u := base.ResolveReference(rel)
	if !sameOrigin(u, c.base) {
		return nil, fmt.Errorf("caldav: refusing to send credentials to %s://%s", u.Scheme, u.Host)
	}
	u.User = nil
	u.Fragment = ""
	return u, nil
}

func (c *Client) checkMultiStatus(resp *http.Response, method, href string) error {
	if resp.StatusCode == http.StatusMultiStatus || resp.StatusCode == http.StatusOK {
		return nil
	}
	code := resp.StatusCode
	closeBody(resp)
	if code == http.StatusNotFound {
		return ErrNotFound
	}
	return fmt.Errorf("caldav: %s %s: unexpected HTTP status %d", method, href, code)
}

func (c *Client) redact(err error) error {
	if err == nil {
		return nil
	}
	return &redactedError{err: err, secret: c.password}
}

type redactedError struct {
	err    error
	secret string
}

func (e *redactedError) Error() string {
	if e.secret == "" {
		return e.err.Error()
	}
	return strings.ReplaceAll(e.err.Error(), e.secret, "[redacted]")
}

func (e *redactedError) Unwrap() error { return e.err }

func xmlHeaders(depth string) map[string]string {
	headers := map[string]string{"Content-Type": "application/xml; charset=utf-8"}
	if depth != "" {
		headers["Depth"] = depth
	}
	return headers
}

func targetLabel(target string) string {
	if target == "" {
		return "the service root"
	}
	return target
}

func isRedirect(code int) bool {
	switch code {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther,
		http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		return true
	}
	return false
}

func sameOrigin(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	if !strings.EqualFold(a.Scheme, b.Scheme) {
		return false
	}
	return strings.EqualFold(originHost(a), originHost(b))
}

func originHost(u *url.URL) string {
	host := strings.ToLower(u.Hostname())
	port := u.Port()
	if port == "" {
		return host
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		if port == "80" {
			return host
		}
	case "https":
		if port == "443" {
			return host
		}
	}
	return net.JoinHostPort(host, port)
}

func hrefPath(u *url.URL) string {
	p := u.EscapedPath()
	if p == "" {
		p = "/"
	}
	if u.RawQuery != "" {
		p += "?" + u.RawQuery
	}
	return p
}

func responseURL(resp *http.Response) *url.URL {
	if resp != nil && resp.Request != nil && resp.Request.URL != nil {
		return resp.Request.URL
	}
	return nil
}

func readXML(resp *http.Response, value any) error {
	defer resp.Body.Close()
	decoder := xml.NewDecoder(io.LimitReader(resp.Body, maxResponseBody))
	if err := decoder.Decode(value); err != nil {
		return fmt.Errorf("caldav: decode XML response: %w", err)
	}
	return nil
}

// collectionID returns a stable UUID-shaped identifier for a collection name.
func collectionID(name string) string {
	sum := sha1.Sum([]byte("supernote-bridge/" + name))
	sum[6] = sum[6]&0x0f | 0x50
	sum[8] = sum[8]&0x3f | 0x80
	h := hex.EncodeToString(sum[:16])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

// bodySnippet returns the start of an error response body for an error
// message, formatted as ": <text>", or "" when the body is empty.
func bodySnippet(resp *http.Response) string {
	if resp == nil || resp.Body == nil {
		return ""
	}
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	text := strings.Join(strings.Fields(string(data)), " ")
	if text == "" {
		return ""
	}
	return ": " + text
}

func closeBody(resp *http.Response) {
	if resp == nil || resp.Body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	_ = resp.Body.Close()
}

func normalizeComponents(components []string) []string {
	seen := make(map[string]bool, len(components))
	out := make([]string, 0, len(components))
	for _, component := range components {
		component = strings.ToUpper(strings.TrimSpace(component))
		if component == "" || seen[component] {
			continue
		}
		seen[component] = true
		out = append(out, component)
	}
	return out
}

func componentNames(set *msComponentSet) []string {
	if set == nil {
		return nil
	}
	names := make([]string, 0, len(set.Comps))
	for _, comp := range set.Comps {
		name := strings.ToUpper(strings.TrimSpace(comp.Name))
		if name != "" {
			names = append(names, name)
		}
	}
	return normalizeComponents(names)
}

// componentsMatch treats an existing collection with no advertised component
// set as accepting every component, as RFC 4791 specifies. Otherwise the
// sets must be equal, so a task list is never mistaken for an event calendar
// that happens to share its display name.
func componentsMatch(existing, wanted []string) bool {
	existing = normalizeComponents(existing)
	if len(existing) == 0 {
		return true
	}
	wanted = normalizeComponents(wanted)
	if len(existing) != len(wanted) {
		return false
	}
	a := append([]string(nil), existing...)
	b := append([]string(nil), wanted...)
	sort.Strings(a)
	sort.Strings(b)
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func findCollection(collections []Collection, name string, components []string) (Collection, bool) {
	for _, col := range collections {
		if col.Name == name && componentsMatch(col.Components, components) {
			return col, true
		}
	}
	return Collection{}, false
}

func cleanETag(etag string) string {
	etag = strings.TrimSpace(etag)
	if etag == "" {
		return ""
	}
	if strings.HasPrefix(etag, "W/") {
		rest := strings.TrimSpace(strings.TrimPrefix(etag, "W/"))
		if strings.HasPrefix(rest, `"`) {
			return "W/" + rest
		}
		return `W/"` + rest + `"`
	}
	if strings.HasPrefix(etag, `"`) {
		return etag
	}
	return `"` + etag + `"`
}

// The mkcalendar root element belongs to the CalDAV namespace (RFC 4791,
// section 5.3.1), not DAV:. Fastmail rejects the wrong namespace with 400.
func mkcalendarBody(name string, components []string) string {
	var b strings.Builder
	b.WriteString(xmlHeader)
	b.WriteString(`<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">`)
	b.WriteString(`<d:set><d:prop>`)
	b.WriteString(`<d:displayname>`)
	b.WriteString(escapeXMLText(name))
	b.WriteString(`</d:displayname>`)
	b.WriteString(`<c:supported-calendar-component-set>`)
	for _, component := range components {
		b.WriteString(`<c:comp name="`)
		b.WriteString(escapeXMLAttr(component))
		b.WriteString(`"/>`)
	}
	b.WriteString(`</c:supported-calendar-component-set>`)
	b.WriteString(`</d:prop></d:set></c:mkcalendar>`)
	return b.String()
}

func calendarQueryBody(col Collection) string {
	component := ""
	if len(col.Components) > 0 {
		component = strings.ToUpper(strings.TrimSpace(col.Components[0]))
	}
	var b strings.Builder
	b.WriteString(xmlHeader)
	b.WriteString(`<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">`)
	b.WriteString(`<d:prop><d:getetag/><c:calendar-data/></d:prop>`)
	b.WriteString(`<c:filter><c:comp-filter name="VCALENDAR">`)
	if component != "" {
		b.WriteString(`<c:comp-filter name="`)
		b.WriteString(escapeXMLAttr(component))
		b.WriteString(`"/>`)
	}
	b.WriteString(`</c:comp-filter></c:filter>`)
	b.WriteString(`</c:calendar-query>`)
	return b.String()
}

func escapeXMLText(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func escapeXMLAttr(s string) string {
	return strings.ReplaceAll(escapeXMLText(s), `"`, "&quot;")
}

const propfindPrincipalBody = xmlHeader +
	`<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`

const propfindHomeSetBody = xmlHeader +
	`<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`

const propfindCollectionsBody = xmlHeader +
	`<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>` +
	`<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>` +
	`</d:prop></d:propfind>`

// XML response shapes. Namespace URIs, not prefixes, drive matching, so any
// prefix a server chooses is accepted.

type multistatus struct {
	XMLName   xml.Name     `xml:"DAV: multistatus"`
	Responses []msResponse `xml:"DAV: response"`
}

type msResponse struct {
	Href      string       `xml:"DAV: href"`
	Propstats []msPropstat `xml:"DAV: propstat"`
}

type msPropstat struct {
	Status string `xml:"DAV: status"`
	Prop   msProp `xml:"DAV: prop"`
}

type msProp struct {
	CurrentUserPrincipal *msHref         `xml:"DAV: current-user-principal"`
	CalendarHomeSet      *msHref         `xml:"urn:ietf:params:xml:ns:caldav calendar-home-set"`
	DisplayName          *string         `xml:"DAV: displayname"`
	ComponentSet         *msComponentSet `xml:"urn:ietf:params:xml:ns:caldav supported-calendar-component-set"`
	ResourceType         *msResourceType `xml:"DAV: resourcetype"`
	ETag                 string          `xml:"DAV: getetag"`
	CalendarData         string          `xml:"urn:ietf:params:xml:ns:caldav calendar-data"`
}

type msHref struct {
	Href string `xml:"DAV: href"`
}

type msComponentSet struct {
	Comps []msComp `xml:"urn:ietf:params:xml:ns:caldav comp"`
}

type msComp struct {
	Name string `xml:"name,attr"`
}

type msResourceType struct {
	Collection *struct{} `xml:"DAV: collection"`
	Calendar   *struct{} `xml:"urn:ietf:params:xml:ns:caldav calendar"`
}

func firstOKProp(ms multistatus) (msProp, bool) {
	for _, response := range ms.Responses {
		if prop, ok := responseProp(response); ok {
			return prop, true
		}
	}
	return msProp{}, false
}

func responseProp(response msResponse) (msProp, bool) {
	var merged msProp
	found := false
	for _, propstat := range response.Propstats {
		if !propstatOK(propstat.Status) {
			continue
		}
		found = true
		prop := propstat.Prop
		if prop.CurrentUserPrincipal != nil {
			merged.CurrentUserPrincipal = prop.CurrentUserPrincipal
		}
		if prop.CalendarHomeSet != nil {
			merged.CalendarHomeSet = prop.CalendarHomeSet
		}
		if prop.DisplayName != nil {
			merged.DisplayName = prop.DisplayName
		}
		if prop.ComponentSet != nil {
			merged.ComponentSet = prop.ComponentSet
		}
		if prop.ResourceType != nil {
			merged.ResourceType = prop.ResourceType
		}
		if prop.ETag != "" {
			merged.ETag = prop.ETag
		}
		if prop.CalendarData != "" {
			merged.CalendarData = prop.CalendarData
		}
	}
	return merged, found
}

func propstatOK(status string) bool {
	status = strings.TrimSpace(status)
	if status == "" {
		return true
	}
	fields := strings.Fields(status)
	if len(fields) < 2 {
		return false
	}
	code, err := strconv.Atoi(fields[1])
	return err == nil && code >= 200 && code < 300
}
