# VM test for the static-hosting half of the ingress module: the headers the
# nvim web demo needs, its per-path cache policy, Range support and MIME types.
#
# The public path (cloudflared tunnel, DNS, Cloudflare caching) is not part of
# this test; it boots nginx alone with the route the module defines.
{
  pkgs,
  ...
}:
let
  # An arbitrary 5 MiB image, so the Range assertions have a known size. The
  # module's cache rules key off the URL prefix, so the name does not need the
  # content hash that site.nix generates.
  imageSize = 5 * 1024 * 1024;

  site = pkgs.runCommand "fake-nvim-web-demo-site" { } ''
    mkdir -p $out/img $out/vendor $out/fonts

    printf '<!doctype html><title>fake demo</title>\n' > $out/index.html
    printf 'console.log("fake");\n' > $out/main.js
    printf '{"distro":"/img/test.erofs","repo":""}\n' > $out/site.json

    head -c ${toString imageSize} /dev/urandom > $out/img/test.erofs
    printf '\0asm\1\0\0\0' > $out/vendor/test.wasm
    printf 'export {};\n' > $out/vendor/test.mjs
    printf 'not-a-real-font' > $out/fonts/test.woff2
  '';
in
pkgs.testers.runNixOSTest {
  name = "nvim-web-demo-ingress";

  nodes.server =
    { pkgs, ... }:
    {
      imports = [
        ../../../../nixos-modules/ingress.nix
        ../../../../nixos-modules/nvim-web-demo.nix
      ];

      # The module defaults its package to the flake output; the test supplies a
      # stub flake so a package is available without a flake evaluation.
      _module.args.self = {
        packages.${pkgs.stdenv.hostPlatform.system}.nvim-web-demo-site = site;
      };

      my = {
        nvimWebDemo = {
          enable = true;
          ingress.enable = true;
        };
      };

      environment.systemPackages = [ pkgs.curl ];

      virtualisation.memorySize = 1024;
    };

  testScript = ''
    # Header dumps only; the body is never wanted. The Host header is what the
    # Cloudflare tunnel sets (origin_request.http_host_header = route name).
    ORIGIN = "http://127.0.0.1:8080"
    CURL = (
      "curl -sS -D - -o /dev/null -H 'Host: nvim-web-demo'"
      + " -H 'Accept-Encoding: gzip'"
    )

    def headers(path, extra=""):
        return server.succeed(f"{CURL}{extra} {ORIGIN}{path}")

    def status(response):
        return response.split("\n", 1)[0].strip()

    server.wait_for_unit("nginx.service")
    server.wait_for_open_port(8080)

    # Entry point: isolation headers and a revalidating cache policy.
    index = headers("/")
    assert status(index).endswith("200 OK"), index
    assert "Content-Type: text/html" in index, index
    assert "Cross-Origin-Opener-Policy: same-origin" in index, index
    assert "Cross-Origin-Embedder-Policy: require-corp" in index, index
    assert "Cross-Origin-Resource-Policy: same-origin" in index, index
    assert "Cache-Control: no-cache" in index, index

    # Content-hashed images: immutable caching, and the isolation headers must
    # survive the nested location (nginx drops inherited add_header when a
    # location declares its own).
    image = headers("/img/test.erofs")
    assert status(image).endswith("200 OK"), image
    assert "Cache-Control: public, max-age=31536000, immutable" in image, image
    assert "Cross-Origin-Opener-Policy: same-origin" in image, image
    assert "Cross-Origin-Embedder-Policy: require-corp" in image, image
    assert "Content-Type: application/octet-stream" in image, image
    assert "Accept-Ranges: bytes" in image, image
    assert "Content-Encoding" not in image, image

    # Range requests are what unkernel's HTTP disk layer requires: a single
    # range answered with 206 and an exact Content-Range, never a plain 200.
    first = headers("/img/test.erofs", " -r 0-9")
    assert status(first).startswith("HTTP/1.1 206"), first
    assert "Content-Range: bytes 0-9/${toString imageSize}" in first, first
    assert "Content-Length: 10" in first, first

    middle = headers("/img/test.erofs", " -r 1000000-1000009")
    assert status(middle).startswith("HTTP/1.1 206"), middle
    assert "Content-Range: bytes 1000000-1000009/${toString imageSize}" in middle, middle

    body_size = server.succeed(
      "curl -sS -r 0-9 -H 'Host: nvim-web-demo' http://127.0.0.1:8080/img/test.erofs | wc -c"
    ).strip()
    assert body_size == "10", f"range body was {body_size} bytes"

    # MIME types the browser needs: wasm must be application/wasm or the module
    # stream fails, and .mjs must not fall back to text/plain.
    wasm = headers("/vendor/test.wasm")
    assert "Content-Type: application/wasm" in wasm, wasm
    assert "Cache-Control: public, max-age=31536000, immutable" in wasm, wasm

    module = headers("/vendor/test.mjs")
    assert "Content-Type: text/javascript" in module, module

    font = headers("/fonts/test.woff2")
    assert "Content-Type: font/woff2" in font, font

    # Unhandled paths still carry the isolation headers.
    missing = headers("/does-not-exist")
    assert status(missing).endswith("404 Not Found"), missing
    assert "Cross-Origin-Opener-Policy: same-origin" in missing, missing
  '';
}
