package caldav

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

const (
	testUser     = "bridge@example.test"
	testPassword = "app-password-9f3c"
)

type stubRequest struct {
	Method        string
	Path          string
	Depth         string
	ContentType   string
	IfMatch       string
	IfNoneMatch   string
	Authorization string
	Body          []byte
}

type stubServer struct {
	t        *testing.T
	mu       sync.Mutex
	requests []stubRequest
	handle   func(w http.ResponseWriter, r *http.Request, body []byte)
}

func newStub(t *testing.T, handle func(w http.ResponseWriter, r *http.Request, body []byte)) (*stubServer, *httptest.Server) {
	t.Helper()
	stub := &stubServer{t: t, handle: handle}
	server := httptest.NewServer(stub)
	t.Cleanup(server.Close)
	return stub, server
}

func (s *stubServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		s.t.Errorf("read request body: %v", err)
	}
	s.mu.Lock()
	s.requests = append(s.requests, stubRequest{
		Method:        r.Method,
		Path:          r.URL.Path,
		Depth:         r.Header.Get("Depth"),
		ContentType:   r.Header.Get("Content-Type"),
		IfMatch:       r.Header.Get("If-Match"),
		IfNoneMatch:   r.Header.Get("If-None-Match"),
		Authorization: r.Header.Get("Authorization"),
		Body:          body,
	})
	s.mu.Unlock()
	s.handle(w, r, body)
}

func (s *stubServer) all() []stubRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]stubRequest(nil), s.requests...)
}

func (s *stubServer) count(method, path string) int {
	n := 0
	for _, request := range s.all() {
		if request.Method == method && request.Path == path {
			n++
		}
	}
	return n
}

func (s *stubServer) first(method, path string) (stubRequest, bool) {
	for _, request := range s.all() {
		if request.Method == method && request.Path == path {
			return request, true
		}
	}
	return stubRequest{}, false
}

func newTestClient(t *testing.T, server *httptest.Server) *Client {
	t.Helper()
	return NewClient(server.URL, testUser, testPassword, server.Client())
}

func requireBasicAuth(t *testing.T, r *http.Request) bool {
	t.Helper()
	user, password, ok := r.BasicAuth()
	if !ok || user != testUser || password != testPassword {
		t.Errorf("request %s %s has basic auth %q/%q (ok=%v), want %q/%q", r.Method, r.URL.Path, user, password, ok, testUser, testPassword)
		return false
	}
	return true
}

func writeMultiStatus(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(http.StatusMultiStatus)
	_, _ = io.WriteString(w, body)
}

func serveDiscovery(w http.ResponseWriter, r *http.Request) bool {
	switch {
	case r.Method == "PROPFIND" && r.URL.Path == "/":
		writeMultiStatus(w, `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/</d:href>
    <d:propstat>
      <d:prop><d:current-user-principal><d:href>/principals/user/</d:href></d:current-user-principal></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`)
		return true
	case r.Method == "PROPFIND" && r.URL.Path == "/principals/user/":
		writeMultiStatus(w, `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/principals/user/</D:href>
    <D:propstat>
      <D:prop><C:calendar-home-set><D:href>/calendars/user/</D:href></C:calendar-home-set></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`)
		return true
	}
	return false
}

func TestCalendarHomeDiscovery(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if !serveDiscovery(w, r) {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	home, err := client.CalendarHome(context.Background())
	if err != nil {
		t.Fatalf("CalendarHome: %v", err)
	}
	if home != "/calendars/user/" {
		t.Fatalf("CalendarHome = %q, want /calendars/user/", home)
	}

	principal, ok := stub.first("PROPFIND", "/")
	if !ok {
		t.Fatal("no PROPFIND on the service root")
	}
	if principal.Depth != "0" {
		t.Errorf("root PROPFIND Depth = %q, want 0", principal.Depth)
	}
	if !strings.Contains(principal.ContentType, "application/xml") {
		t.Errorf("root PROPFIND Content-Type = %q, want application/xml", principal.ContentType)
	}
	if !strings.Contains(string(principal.Body), `xmlns:d="DAV:"`) {
		t.Errorf("root PROPFIND body does not declare the DAV: namespace with a d: prefix:\n%s", principal.Body)
	}
	if !strings.Contains(string(principal.Body), "<d:current-user-principal/>") {
		t.Errorf("root PROPFIND body does not ask for current-user-principal:\n%s", principal.Body)
	}

	homeSet, ok := stub.first("PROPFIND", "/principals/user/")
	if !ok {
		t.Fatal("no PROPFIND on the principal")
	}
	if homeSet.Depth != "0" {
		t.Errorf("principal PROPFIND Depth = %q, want 0", homeSet.Depth)
	}
	if !strings.Contains(string(homeSet.Body), `<c:calendar-home-set/>`) {
		t.Errorf("principal PROPFIND body does not ask for calendar-home-set:\n%s", homeSet.Body)
	}
}

func TestDiscoveryFollowsSameOriginRedirectWithPropfind(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if r.URL.Path == "/" {
			http.Redirect(w, r, "/dav/", http.StatusMovedPermanently)
			return
		}
		if r.URL.Path == "/dav/" {
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/user/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
			return
		}
		if !serveDiscovery(w, r) {
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	home, err := client.CalendarHome(context.Background())
	if err != nil {
		t.Fatalf("CalendarHome: %v", err)
	}
	if home != "/calendars/user/" {
		t.Fatalf("CalendarHome = %q", home)
	}
	redirected, ok := stub.first("PROPFIND", "/dav/")
	if !ok {
		t.Fatalf("redirect target was not requested with PROPFIND; requests: %+v", stub.all())
	}
	if redirected.Depth != "0" {
		t.Errorf("redirected PROPFIND Depth = %q, want 0", redirected.Depth)
	}
}

func TestCrossOriginRedirectNotFollowed(t *testing.T) {
	var otherRequests int
	var otherMu sync.Mutex
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		otherMu.Lock()
		otherRequests++
		otherMu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer other.Close()

	_, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		http.Redirect(w, r, other.URL+"/steal", http.StatusTemporaryRedirect)
	})
	client := newTestClient(t, server)

	_, err := client.Get(context.Background(), "/object.ics")
	if err == nil {
		t.Fatal("Get followed a cross-origin redirect, want an error")
	}
	if !strings.Contains(err.Error(), "refusing redirect") {
		t.Fatalf("error = %v, want a refusal to redirect", err)
	}
	otherMu.Lock()
	defer otherMu.Unlock()
	if otherRequests != 0 {
		t.Fatalf("cross-origin server received %d requests, want 0", otherRequests)
	}
}

func TestListCollections(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		if r.Method == "PROPFIND" && r.URL.Path == "/calendars/user/" {
			writeMultiStatus(w, `<?xml version="1.0" encoding="utf-8"?>
<m:multistatus xmlns:m="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <m:response>
    <m:href>/calendars/user/</m:href>
    <m:propstat>
      <m:prop><m:resourcetype><m:collection/></m:resourcetype><m:displayname>user</m:displayname></m:prop>
      <m:status>HTTP/1.1 200 OK</m:status>
    </m:propstat>
  </m:response>
  <response xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
    <href>/calendars/user/Events/</href>
    <propstat>
      <prop>
        <resourcetype><collection/><c:calendar/></resourcetype>
        <displayname>Events</displayname>
        <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
  <x:response xmlns:x="DAV:" xmlns:q="urn:ietf:params:xml:ns:caldav">
    <x:href>/calendars/user/Tasks/</x:href>
    <x:propstat>
      <x:prop>
        <x:resourcetype><x:collection/><q:calendar/></x:resourcetype>
        <x:displayname>Tasks</x:displayname>
        <q:supported-calendar-component-set><q:comp name="VTODO"/></q:supported-calendar-component-set>
      </x:prop>
      <x:status>HTTP/1.1 200 OK</x:status>
    </x:propstat>
  </x:response>
  <d:response xmlns:d="DAV:">
    <d:href>/calendars/user/Contacts/</d:href>
    <d:propstat>
      <d:prop><d:resourcetype><d:collection/></d:resourcetype><d:displayname>Contacts</d:displayname></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</m:multistatus>`)
			return
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	})
	client := newTestClient(t, server)

	collections, err := client.ListCollections(context.Background())
	if err != nil {
		t.Fatalf("ListCollections: %v", err)
	}
	if len(collections) != 2 {
		t.Fatalf("ListCollections returned %d collections, want 2: %+v", len(collections), collections)
	}
	if collections[0].Href != "/calendars/user/Events/" || collections[0].Name != "Events" {
		t.Errorf("first collection = %+v", collections[0])
	}
	if len(collections[0].Components) != 1 || collections[0].Components[0] != "VEVENT" {
		t.Errorf("first collection components = %v, want [VEVENT]", collections[0].Components)
	}
	if collections[1].Href != "/calendars/user/Tasks/" || collections[1].Name != "Tasks" {
		t.Errorf("second collection = %+v", collections[1])
	}
	if len(collections[1].Components) != 1 || collections[1].Components[0] != "VTODO" {
		t.Errorf("second collection components = %v, want [VTODO]", collections[1].Components)
	}

	listRequest, ok := stub.first("PROPFIND", "/calendars/user/")
	if !ok {
		t.Fatal("no PROPFIND on the calendar home")
	}
	if listRequest.Depth != "1" {
		t.Errorf("calendar home PROPFIND Depth = %q, want 1", listRequest.Depth)
	}
	if !strings.Contains(string(listRequest.Body), `<c:supported-calendar-component-set/>`) {
		t.Errorf("calendar home PROPFIND body does not ask for component sets:\n%s", listRequest.Body)
	}
}

func TestEnsureCollectionFindsExistingMatch(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		switch {
		case r.Method == "PROPFIND" && r.URL.Path == "/calendars/user/":
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/calendars/user/Tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	collection, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"})
	if err != nil {
		t.Fatalf("EnsureCollection: %v", err)
	}
	if collection.Href != "/calendars/user/Tasks/" || collection.Name != "Tasks" {
		t.Fatalf("EnsureCollection = %+v", collection)
	}
	if got := stub.count("MKCALENDAR", "/calendars/user/"+collectionID("Tasks")+"/"); got != 0 {
		t.Fatalf("EnsureCollection made %d MKCALENDAR requests for an existing collection, want 0", got)
	}
}

func TestEnsureCollectionCreatesExactRequest(t *testing.T) {
	var created bool
	var mu sync.Mutex
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		mu.Lock()
		exists := created
		mu.Unlock()
		switch {
		case r.Method == "PROPFIND" && r.URL.Path == "/calendars/user/":
			entry := ""
			if exists {
				entry = `<d:response><d:href>/calendars/user/Tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
			}
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">`+entry+`</d:multistatus>`)
		case r.Method == "MKCALENDAR" && r.URL.Path == "/calendars/user/"+collectionID("Tasks")+"/":
			mu.Lock()
			created = true
			mu.Unlock()
			w.Header().Set("Location", "/calendars/user/Tasks/")
			w.WriteHeader(http.StatusCreated)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	collection, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"})
	if err != nil {
		t.Fatalf("EnsureCollection: %v", err)
	}
	if collection.Href != "/calendars/user/Tasks/" {
		t.Fatalf("created collection href = %q", collection.Href)
	}
	if len(collection.Components) != 1 || collection.Components[0] != "VTODO" {
		t.Fatalf("created collection components = %v", collection.Components)
	}

	request, ok := stub.first("MKCALENDAR", "/calendars/user/"+collectionID("Tasks")+"/")
	if !ok {
		t.Fatalf("no MKCALENDAR request; requests: %+v", stub.all())
	}
	wantBody := `<?xml version="1.0" encoding="utf-8"?>` + "\n" +
		`<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`
	if string(request.Body) != wantBody {
		t.Fatalf("MKCALENDAR body:\n%s\nwant:\n%s", request.Body, wantBody)
	}
	if !strings.Contains(request.ContentType, "application/xml") {
		t.Fatalf("MKCALENDAR Content-Type = %q", request.ContentType)
	}
	if request.Depth != "" {
		t.Fatalf("MKCALENDAR Depth = %q, want no Depth header", request.Depth)
	}

	again, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"})
	if err != nil {
		t.Fatalf("second EnsureCollection: %v", err)
	}
	if again.Href != collection.Href {
		t.Fatalf("second EnsureCollection href = %q, want %q", again.Href, collection.Href)
	}
	if got := stub.count("MKCALENDAR", "/calendars/user/"+collectionID("Tasks")+"/"); got != 1 {
		t.Fatalf("EnsureCollection made %d MKCALENDAR requests, want 1", got)
	}
}

func TestEnsureCollectionDoesNotReuseDifferentComponentSet(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		switch {
		case r.Method == "PROPFIND" && r.URL.Path == "/calendars/user/":
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/calendars/user/Tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
		case r.Method == "MKCALENDAR" && r.URL.Path == "/calendars/user/"+collectionID("Tasks")+"/":
			if !strings.Contains(string(body), `<c:comp name="VTODO"/>`) {
				t.Errorf("MKCALENDAR body does not request VTODO:\n%s", body)
			}
			w.WriteHeader(http.StatusCreated)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	if _, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"}); err != nil {
		t.Fatalf("EnsureCollection: %v", err)
	}
	if got := stub.count("MKCALENDAR", "/calendars/user/"+collectionID("Tasks")+"/"); got != 1 {
		t.Fatalf("EnsureCollection reused a same-named VEVENT calendar: MKCALENDAR count = %d", got)
	}
}

func TestListObjectsParsesMixedPrefixesAndETags(t *testing.T) {
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if r.Method == "REPORT" && r.URL.Path == "/calendars/user/Tasks/" {
			if r.Header.Get("Depth") != "1" {
				t.Errorf("REPORT Depth = %q, want 1", r.Header.Get("Depth"))
			}
			if !strings.Contains(string(body), `<c:comp-filter name="VTODO"/>`) {
				t.Errorf("REPORT does not filter on VTODO:\n%s", body)
			}
			writeMultiStatus(w, `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/calendars/user/Tasks/one.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"etag-one"</d:getetag>
        <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:one
SUMMARY:one
END:VTODO
END:VCALENDAR
</c:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <x:response xmlns:x="DAV:" xmlns:q="urn:ietf:params:xml:ns:caldav">
    <x:href>/calendars/user/Tasks/two.ics</x:href>
    <x:propstat>
      <x:prop>
        <x:getetag>etag-two</x:getetag>
        <q:calendar-data>BEGIN:VCALENDAR
BEGIN:VTODO
UID:two
SUMMARY:two &lt;not xml&gt;
END:VTODO
END:VCALENDAR
</q:calendar-data>
      </x:prop>
      <x:status>HTTP/1.1 200 OK</x:status>
    </x:propstat>
  </x:response>
  <d:response>
    <d:href>/calendars/user/Tasks/failed.ics</d:href>
    <d:propstat>
      <d:prop><d:getetag>"ignored"</d:getetag></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`)
			return
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	})
	client := newTestClient(t, server)

	objects, err := client.List(context.Background(), Collection{Href: "/calendars/user/Tasks/", Components: []string{"VTODO"}})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(objects) != 2 {
		t.Fatalf("List returned %d objects, want 2: %+v", len(objects), objects)
	}
	if objects[0].Href != "/calendars/user/Tasks/one.ics" || objects[0].ETag != `"etag-one"` {
		t.Errorf("first object = %+v", objects[0])
	}
	if objects[1].Href != "/calendars/user/Tasks/two.ics" || objects[1].ETag != `"etag-two"` {
		t.Errorf("second object = %+v", objects[1])
	}
	if !strings.Contains(objects[1].Data, "two <not xml>") {
		t.Errorf("calendar-data was not XML-decoded: %q", objects[1].Data)
	}
	if _, ok := stub.first("REPORT", "/calendars/user/Tasks/"); !ok {
		t.Fatal("no REPORT request")
	}
}

func TestPutCreateUpdateAndPrecondition(t *testing.T) {
	const path = "/calendars/user/Events/event-1.ics"
	var currentETag string
	var mu sync.Mutex
	var stub *stubServer
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		mu.Lock()
		etag := currentETag
		mu.Unlock()
		switch {
		case r.Method == "PUT" && r.URL.Path == path:
			if r.Header.Get("Content-Type") != "text/calendar; charset=utf-8" {
				t.Errorf("PUT Content-Type = %q", r.Header.Get("Content-Type"))
			}
			if match := r.Header.Get("If-Match"); match != "" {
				if match != etag {
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
			} else if r.Header.Get("If-None-Match") == "*" {
				if etag != "" {
					w.WriteHeader(http.StatusPreconditionFailed)
					return
				}
			}
			mu.Lock()
			currentETag = fmt.Sprintf(`"v%d"`, len(stub.all()))
			updated := currentETag
			mu.Unlock()
			if etag == "" {
				w.Header().Set("ETag", updated)
				w.WriteHeader(http.StatusCreated)
				return
			}
			// An update without an ETag header forces the HEAD fallback.
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "HEAD" && r.URL.Path == path:
			mu.Lock()
			w.Header().Set("ETag", currentETag)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)
	collection := Collection{Href: "/calendars/user/Events/", Components: []string{"VEVENT"}}

	etag, err := client.Put(context.Background(), collection, "event-1", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "")
	if err != nil {
		t.Fatalf("create Put: %v", err)
	}
	if etag == "" {
		t.Fatal("create Put returned an empty ETag")
	}
	createRequest, ok := stub.first("PUT", path)
	if !ok {
		t.Fatal("no create PUT")
	}
	if createRequest.IfNoneMatch != "*" || createRequest.IfMatch != "" {
		t.Fatalf("create Put headers If-None-Match=%q If-Match=%q", createRequest.IfNoneMatch, createRequest.IfMatch)
	}

	updatedETag, err := client.Put(context.Background(), collection, "event-1", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", etag)
	if err != nil {
		t.Fatalf("update Put: %v", err)
	}
	if updatedETag == "" || updatedETag == etag {
		t.Fatalf("update Put ETag = %q, previous %q; want a new non-empty ETag", updatedETag, etag)
	}
	if got := stub.count("HEAD", path); got != 1 {
		t.Fatalf("HEAD fallback count = %d, want 1", got)
	}

	_, err = client.Put(context.Background(), collection, "event-1", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", etag)
	if !errors.Is(err, ErrPreconditionFailed) {
		t.Fatalf("stale If-Match error = %v, want ErrPreconditionFailed", err)
	}

	_, err = client.Put(context.Background(), collection, "event-1", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "")
	if !errors.Is(err, ErrPreconditionFailed) {
		t.Fatalf("create-only conflict error = %v, want ErrPreconditionFailed", err)
	}
}

func TestEnsureCollectionConflictRechecks(t *testing.T) {
	var lists int
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		switch {
		case r.Method == "PROPFIND" && r.URL.Path == "/calendars/user/":
			lists++
			entry := ""
			if lists > 1 {
				entry = `<d:response><d:href>/calendars/user/Tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
			}
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">`+entry+`</d:multistatus>`)
		case r.Method == "MKCALENDAR" && r.URL.Path == "/calendars/user/"+collectionID("Tasks")+"/":
			// Radicale reports an existing collection this way instead of
			// the RFC 4791 405.
			w.WriteHeader(http.StatusConflict)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	collection, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"})
	if err != nil {
		t.Fatalf("EnsureCollection after 409: %v", err)
	}
	if collection.Href != "/calendars/user/Tasks/" {
		t.Fatalf("EnsureCollection href = %q", collection.Href)
	}
	if got := stub.count("PROPFIND", "/calendars/user/"); got != 2 {
		t.Fatalf("calendar home PROPFIND count = %d, want 2 (initial list and re-list)", got)
	}
}

func TestPutFetchesETagWithGetWhenHeadIsUnsupported(t *testing.T) {
	const path = "/calendars/user/Events/event-1.ics"
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		switch {
		case r.Method == "PUT" && r.URL.Path == path:
			w.WriteHeader(http.StatusCreated) // no ETag header
		case r.Method == "HEAD" && r.URL.Path == path:
			w.WriteHeader(http.StatusMethodNotAllowed)
		case r.Method == "GET" && r.URL.Path == path:
			w.Header().Set("ETag", "etag-from-get")
			w.WriteHeader(http.StatusOK)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	etag, err := client.Put(context.Background(), Collection{Href: "/calendars/user/Events/", Components: []string{"VEVENT"}}, "event-1", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "")
	if err != nil {
		t.Fatalf("Put: %v", err)
	}
	if etag != `"etag-from-get"` {
		t.Fatalf("Put ETag = %q, want the GET fallback ETag", etag)
	}
	if got := stub.count("HEAD", path); got != 1 {
		t.Fatalf("HEAD count = %d, want 1", got)
	}
	if got := stub.count("GET", path); got != 1 {
		t.Fatalf("GET count = %d, want 1", got)
	}
}

func TestGetAndDelete(t *testing.T) {
	const path = "/calendars/user/Tasks/todo-1.ics"
	stub, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		switch {
		case r.Method == "GET" && r.URL.Path == path:
			if r.Header.Get("If-Match") != "" {
				t.Errorf("GET sent If-Match")
			}
			w.Header().Set("Content-Type", "text/calendar")
			w.Header().Set("ETag", "unquoted-etag")
			_, _ = io.WriteString(w, "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")
		case r.Method == "GET" && r.URL.Path == "/calendars/user/Tasks/missing.ics":
			http.NotFound(w, r)
		case r.Method == "DELETE" && r.URL.Path == path:
			if r.Header.Get("If-Match") != `"v1"` {
				t.Errorf("DELETE If-Match = %q, want \"v1\"", r.Header.Get("If-Match"))
			}
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "DELETE" && r.URL.Path == "/calendars/user/Tasks/missing.ics":
			http.NotFound(w, r)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	object, err := client.Get(context.Background(), path)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if object.ETag != `"unquoted-etag"` {
		t.Errorf("Get ETag = %q, want a quoted ETag", object.ETag)
	}
	if object.Href != path {
		t.Errorf("Get Href = %q, want %q", object.Href, path)
	}
	if !strings.Contains(object.Data, "BEGIN:VCALENDAR") {
		t.Errorf("Get Data = %q", object.Data)
	}

	if _, err := client.Get(context.Background(), "/calendars/user/Tasks/missing.ics"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get missing error = %v, want ErrNotFound", err)
	}

	if err := client.Delete(context.Background(), path, `"v1"`); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := client.Delete(context.Background(), "/calendars/user/Tasks/missing.ics", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete missing error = %v, want ErrNotFound", err)
	}
	if got := stub.count("DELETE", path); got != 1 {
		t.Fatalf("DELETE count = %d, want 1", got)
	}
}

func TestPasswordNeverAppearsInErrors(t *testing.T) {
	_, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		user, password, _ := r.BasicAuth()
		w.WriteHeader(http.StatusInternalServerError)
		// A hostile or noisy server echoing the credentials must not make the
		// client include them in an error.
		_, _ = fmt.Fprintf(w, "rejected credentials for %s:%s", user, password)
	})
	client := newTestClient(t, server)

	_, err := client.Get(context.Background(), "/object.ics")
	if err == nil {
		t.Fatal("Get returned no error for HTTP 500")
	}
	if strings.Contains(err.Error(), testPassword) {
		t.Fatalf("error text contains the password: %v", err)
	}
	if !strings.Contains(err.Error(), "500") {
		t.Fatalf("error = %v, want the HTTP status", err)
	}
}

func TestInvalidBaseURLIsReported(t *testing.T) {
	client := NewClient("://not a url", testUser, testPassword, nil)
	_, err := client.CalendarHome(context.Background())
	if err == nil {
		t.Fatal("CalendarHome with an invalid base URL returned no error")
	}
	if strings.Contains(err.Error(), testPassword) {
		t.Fatalf("error text contains the password: %v", err)
	}
}

func TestEnsureCollectionErrorIncludesServerResponse(t *testing.T) {
	_, server := newStub(t, func(w http.ResponseWriter, r *http.Request, body []byte) {
		requireBasicAuth(t, r)
		if serveDiscovery(w, r) {
			return
		}
		switch r.Method {
		case "PROPFIND":
			writeMultiStatus(w, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>`)
		case "MKCALENDAR":
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte("<html><body>The request was not understood\n by this server</body></html>"))
		default:
			http.NotFound(w, r)
		}
	})
	client := newTestClient(t, server)

	_, err := client.EnsureCollection(context.Background(), "Tasks", []string{"VTODO"})
	if err == nil {
		t.Fatal("EnsureCollection succeeded against a server that answers 400")
	}
	if !strings.Contains(err.Error(), "HTTP 400") && !strings.Contains(err.Error(), "status 400") {
		t.Errorf("error does not name the status: %v", err)
	}
	if !strings.Contains(err.Error(), "The request was not understood by this server") {
		t.Errorf("error does not include the response body: %v", err)
	}
}
