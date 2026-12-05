package caldav

import (
	"context"
	"errors"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestConformance exercises the real CalDAV flow against a live server. It is
// skipped unless all three environment variables are set, so the normal unit
// test run stays self-contained. The NixOS check
// supernote-bridge-caldav runs it against Radicale.
func TestConformance(t *testing.T) {
	baseURL := os.Getenv("SUPERNOTE_BRIDGE_CALDAV_TEST_URL")
	username := os.Getenv("SUPERNOTE_BRIDGE_CALDAV_TEST_USER")
	password := os.Getenv("SUPERNOTE_BRIDGE_CALDAV_TEST_PASS")
	if baseURL == "" || username == "" || password == "" {
		t.Skip("set SUPERNOTE_BRIDGE_CALDAV_TEST_URL, SUPERNOTE_BRIDGE_CALDAV_TEST_USER, and SUPERNOTE_BRIDGE_CALDAV_TEST_PASS to run the conformance test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	client := NewClient(baseURL, username, password, nil)
	home, err := client.CalendarHome(ctx)
	if err != nil {
		t.Fatalf("CalendarHome: %v", err)
	}
	t.Logf("calendar home: %s", home)

	suffix := strconv.FormatInt(time.Now().UnixNano(), 36)
	eventName := "supernote-events-" + suffix
	taskName := "supernote-tasks-" + suffix

	eventCollection, err := client.EnsureCollection(ctx, eventName, []string{"VEVENT"})
	if err != nil {
		t.Fatalf("EnsureCollection(%q, VEVENT): %v", eventName, err)
	}
	t.Logf("event collection: %s", eventCollection.Href)
	if len(eventCollection.Components) != 1 || eventCollection.Components[0] != "VEVENT" {
		t.Fatalf("event collection components = %v, want [VEVENT]", eventCollection.Components)
	}

	taskCollection, err := client.EnsureCollection(ctx, taskName, []string{"VTODO"})
	if err != nil {
		t.Fatalf("EnsureCollection(%q, VTODO): %v", taskName, err)
	}
	t.Logf("task collection: %s", taskCollection.Href)
	if len(taskCollection.Components) != 1 || taskCollection.Components[0] != "VTODO" {
		t.Fatalf("task collection components = %v, want [VTODO]", taskCollection.Components)
	}

	// EnsureCollection must find both again rather than create duplicates.
	againEvents, err := client.EnsureCollection(ctx, eventName, []string{"VEVENT"})
	if err != nil {
		t.Fatalf("second EnsureCollection(VEVENT): %v", err)
	}
	if againEvents.Href != eventCollection.Href {
		t.Fatalf("second EnsureCollection(VEVENT) href = %q, want %q", againEvents.Href, eventCollection.Href)
	}
	againTasks, err := client.EnsureCollection(ctx, taskName, []string{"VTODO"})
	if err != nil {
		t.Fatalf("second EnsureCollection(VTODO): %v", err)
	}
	if againTasks.Href != taskCollection.Href {
		t.Fatalf("second EnsureCollection(VTODO) href = %q, want %q", againTasks.Href, taskCollection.Href)
	}

	start := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	event := Event{
		UID:         "event-" + suffix + "@supernote-bridge.test",
		Summary:     "Conformance event",
		Description: "Created by the supernote-bridge CalDAV conformance test",
		Location:    "Test suite",
		Start:       start,
		End:         end,
		AllDay:      true,
	}
	eventETag, err := client.Put(ctx, eventCollection, event.UID, BuildEvent(event), "")
	if err != nil {
		t.Fatalf("create event: %v", err)
	}
	if eventETag == "" {
		t.Fatal("create event returned an empty ETag")
	}

	event.Summary = "Conformance event updated"
	updatedEventETag, err := client.Put(ctx, eventCollection, event.UID, BuildEvent(event), eventETag)
	if err != nil {
		t.Fatalf("update event: %v", err)
	}
	if updatedEventETag == "" || updatedEventETag == eventETag {
		t.Fatalf("update event ETag = %q, previous %q", updatedEventETag, eventETag)
	}

	if _, err := client.Put(ctx, eventCollection, event.UID, BuildEvent(event), eventETag); !errors.Is(err, ErrPreconditionFailed) {
		t.Fatalf("stale event If-Match error = %v, want ErrPreconditionFailed", err)
	}

	eventObjects, err := client.List(ctx, eventCollection)
	if err != nil {
		t.Fatalf("List events: %v", err)
	}
	eventObject, ok := findObject(eventObjects, event.UID)
	if !ok {
		t.Fatalf("List events did not return %s: %+v", event.UID, eventObjects)
	}
	parsedEvent, err := ParseEvent(eventObject.Data)
	if err != nil {
		t.Fatalf("ParseEvent from List: %v", err)
	}
	if parsedEvent.Summary != event.Summary {
		t.Fatalf("List event summary = %q, want %q", parsedEvent.Summary, event.Summary)
	}
	if !parsedEvent.AllDay || !parsedEvent.Start.Equal(start) || !parsedEvent.End.Equal(end) {
		t.Fatalf("List event range = %v..%v allDay=%v, want %v..%v all-day", parsedEvent.Start, parsedEvent.End, parsedEvent.AllDay, start, end)
	}

	gotEvent, err := client.Get(ctx, eventObject.Href)
	if err != nil {
		t.Fatalf("Get event: %v", err)
	}
	if gotEvent.ETag == "" {
		t.Fatal("Get event returned an empty ETag")
	}
	if _, err := ParseEvent(gotEvent.Data); err != nil {
		t.Fatalf("ParseEvent from Get: %v", err)
	}

	if err := client.Delete(ctx, eventObject.Href, gotEvent.ETag); err != nil {
		t.Fatalf("Delete event: %v", err)
	}
	if _, err := client.Get(ctx, eventObject.Href); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get deleted event error = %v, want ErrNotFound", err)
	}

	due := time.Date(2026, 12, 10, 6, 0, 0, 0, time.UTC)
	todo := Todo{
		UID:          "todo-" + suffix + "@supernote-bridge.test",
		Summary:      "Conformance task, with a comma; and a semicolon",
		Description:  "Created by the supernote-bridge CalDAV conformance test",
		Due:          &due,
		Status:       "NEEDS-ACTION",
		Categories:   "Home,Test",
		LastModified: time.Now().UTC().Truncate(time.Second),
	}
	todoETag, err := client.Put(ctx, taskCollection, todo.UID, BuildTodo(todo), "")
	if err != nil {
		t.Fatalf("create todo: %v", err)
	}
	if todoETag == "" {
		t.Fatal("create todo returned an empty ETag")
	}

	todoObjects, err := client.List(ctx, taskCollection)
	if err != nil {
		t.Fatalf("List todos: %v", err)
	}
	todoObject, ok := findObject(todoObjects, todo.UID)
	if !ok {
		t.Fatalf("List todos did not return %s: %+v", todo.UID, todoObjects)
	}
	parsedTodo, err := ParseTodo(todoObject.Data)
	if err != nil {
		t.Fatalf("ParseTodo from List: %v", err)
	}
	if parsedTodo.Summary != todo.Summary || parsedTodo.Status != todo.Status {
		t.Fatalf("List todo = %+v, want summary %q status %q", parsedTodo, todo.Summary, todo.Status)
	}
	if parsedTodo.Due == nil || !parsedTodo.Due.Equal(due) {
		t.Fatalf("List todo due = %v, want %v", parsedTodo.Due, due)
	}

	gotTodo, err := client.Get(ctx, todoObject.Href)
	if err != nil {
		t.Fatalf("Get todo: %v", err)
	}
	if err := client.Delete(ctx, todoObject.Href, gotTodo.ETag); err != nil {
		t.Fatalf("Delete todo: %v", err)
	}
}

func findObject(objects []Object, uid string) (Object, bool) {
	for _, object := range objects {
		unescaped, err := url.PathUnescape(object.Href)
		if err == nil && strings.HasSuffix(unescaped, "/"+uid+".ics") {
			return object, true
		}
	}
	return Object{}, false
}
