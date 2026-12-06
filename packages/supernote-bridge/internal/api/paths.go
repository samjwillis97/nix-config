package api

import (
	"fmt"
	"path"
	"strings"
)

// deviceStorageRoot is the Android external-storage root the Supernote device
// plugin reports. The bridge translates it to OPC's virtual filesystem paths.
const deviceStorageRoot = "/storage/emulated/0"

// opcRoots maps a device's top-level folder to the OPC container that holds
// it. Most device folders are also OPC root folders, but Note, Document and
// MyStyle live under category containers.
var opcRoots = map[string]string{
	"note":       "NOTE/Note",
	"document":   "DOCUMENT/Document",
	"mystyle":    "NOTE/MyStyle",
	"inbox":      "INBOX",
	"export":     "EXPORT",
	"screenshot": "SCREENSHOT",
}

// DeviceToOPC converts a device-local path such as
// /storage/emulated/0/Note/DAILY.note to the OPC path /NOTE/Note/DAILY.note.
// A path that is already an absolute OPC path is returned cleaned. Relative
// paths and paths that climb out of the device root are rejected.
func DeviceToOPC(devicePath string) (string, error) {
	raw := strings.TrimSpace(devicePath)
	if raw == "" {
		return "", fmt.Errorf("device path is empty")
	}
	for _, segment := range strings.Split(raw, "/") {
		if segment == ".." {
			return "", fmt.Errorf("device path %q must not contain ..", raw)
		}
	}
	cleaned := path.Clean(raw)
	if cleaned == deviceStorageRoot {
		return "", fmt.Errorf("device path %q must name something below %s", raw, deviceStorageRoot)
	}

	if rest, ok := strings.CutPrefix(cleaned, deviceStorageRoot+"/"); ok {
		if rest == "" {
			return "", fmt.Errorf("device path %q must name something below %s", raw, deviceStorageRoot)
		}
		segments := strings.Split(rest, "/")
		container, known := opcRoots[strings.ToLower(segments[0])]
		tail := segments[1:]
		if known {
			if len(tail) == 0 {
				return "/" + container, nil
			}
			return "/" + container + "/" + strings.Join(tail, "/"), nil
		}
		return "/" + rest, nil
	}

	if strings.HasPrefix(cleaned, "/") {
		return cleaned, nil
	}
	return "", fmt.Errorf("device path %q must be absolute", raw)
}
