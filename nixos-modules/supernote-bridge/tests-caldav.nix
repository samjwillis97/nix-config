{
  pkgs,
  ...
}:

# End-to-end check for the CalDAV client and iCalendar helpers.
#
# The test compiles the gated conformance test in internal/caldav at build
# time and runs it in a VM against a real Radicale server with htpasswd
# authentication. It covers principal and calendar-home discovery,
# MKCALENDAR for an event calendar and a task list, conditional PUT, stale
# If-Match, REPORT, GET, parsing the stored objects back, and DELETE.
#
# Radicale and Cyrus (Fastmail) differ in one visible detail: an existing
# collection makes MKCALENDAR fail with 409 Conflict in Radicale, while RFC
# 4791 specifies 405 Method Not Allowed. The client treats both as "already
# exists" and re-lists the home.

let
  username = "bridge";
  password = "caldav-test-password";

  bridge = pkgs.callPackage ../../packages/supernote-bridge { };

  # Compile the conformance test instead of the bridge binary. Reusing the
  # package derivation keeps the vendored dependency set and hash in one place.
  caldavTest = bridge.overrideAttrs (_old: {
    pname = "supernote-bridge-caldav-test";
    doCheck = false;
    buildPhase = ''
      runHook preBuild
      go test -c -o caldav.test ./internal/caldav
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      install -Dm755 caldav.test $out/bin/caldav.test
      runHook postInstall
    '';
  });
in
pkgs.testers.runNixOSTest {
  name = "supernote-bridge-caldav";

  nodes.machine = _: {
    services.radicale = {
      enable = true;
      settings = {
        server.hosts = [ "0.0.0.0:5232" ];
        auth = {
          type = "htpasswd";
          htpasswd_filename = "/etc/radicale/users";
          htpasswd_encryption = "plain";
        };
        rights.type = "owner_only";
      };
    };

    # Radicale reads this file as the radicale user.
    environment.etc."radicale/users".text = "${username}:${password}\n";

    networking.firewall.allowedTCPPorts = [ 5232 ];
  };

  testScript = ''
    start_all()
    machine.wait_for_unit("radicale.service")
    machine.wait_for_open_port(5232)

    output = machine.succeed(
        "SUPERNOTE_BRIDGE_CALDAV_TEST_URL=http://127.0.0.1:5232/ "
        "SUPERNOTE_BRIDGE_CALDAV_TEST_USER=${username} "
        "SUPERNOTE_BRIDGE_CALDAV_TEST_PASS=${password} "
        "${caldavTest}/bin/caldav.test -test.v -test.run '^TestConformance$' -test.timeout 120s"
    )
    assert "--- PASS: TestConformance" in output, output
  '';
}
