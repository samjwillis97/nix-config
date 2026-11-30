{
  lib,
  writers,
  python3,
  runCommand,
}:

let
  cli = writers.writePython3Bin "supernote-epub-css" { } ./supernote_epub_css.py;

  tests =
    runCommand "supernote-epub-css-tests"
      {
        nativeBuildInputs = [ python3 ];
      }
      ''
        cd ${./.}
        ${python3.interpreter} -m unittest discover -s . -p 'test_*.py'
        touch $out
      '';
in
cli
// {
  inherit tests;

  meta = {
    description = "Inject CSS into EPUB files synced to a Supernote private cloud INBOX and reconcile their sync metadata";
    mainProgram = "supernote-epub-css";
    platforms = lib.platforms.unix;
  };
}
