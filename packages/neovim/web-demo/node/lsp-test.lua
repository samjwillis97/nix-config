-- Guest-side checks for lsp.mjs, run inside the configured nvim (loaded by
-- `nvim --headless -c "luafile ..."` as uid 1000, never with -u NONE).
--
-- Nothing here starts nixd or sets up conform: opening a .nix file must be
-- enough for the user's own config to attach nixd, and a plain `:write`
-- must be enough for format-on-save to run nixfmt. Every stage records its
-- own result and keeps going after a failure, so one broken check does not
-- hide the state of the later checks; the outcome lands as JSON in
-- RESULT_PATH for the host harness to grade.

-- Paths inside the guest: the repository kw-init mounted for the visitor.
local REPO_DIR = "/home/user/nix-config"
local FLAKE_PATH = REPO_DIR .. "/flake.nix"
local RESULT_PATH = "/home/user/kw-lsp-result.json"
local DIAGNOSTIC_PATH = REPO_DIR .. "/kw-lsp-diagnostic.nix"
local DEFINE_PATH = REPO_DIR .. "/kw-lsp-definition.nix"
local COMPLETE_PATH = REPO_DIR .. "/kw-lsp-completion.nix"
local PKGS_PATH = REPO_DIR .. "/kw-lsp-pkgs.nix"
local FORMAT_PATH = REPO_DIR .. "/kw-lsp-format.nix"

-- The nixpkgs source tree kw-init mounts from the third disk, when the
-- harness attached one. Its presence is what the pkgs stages gate on: with
-- no tree there is nothing to complete against, and the host harness does
-- not expect the pkgs checks at all.
local PKGS_SOURCE_DIR = "/mnt/pkgs/source"

-- Polling bounds: generous against a wasm guest on a busy runner, because a
-- passing run never waits them out (every wait returns as soon as the
-- condition holds).
local POLL_INTERVAL_MS = 50
local ATTACH_TIMEOUT_MS = 60000
local DIAGNOSTIC_TIMEOUT_MS = 60000
local DEFINITION_TIMEOUT_MS = 60000
local COMPLETION_TIMEOUT_MS = 60000
local REQUEST_TIMEOUT_MS = 5000
local COMPLETION_RETRY_WAIT_MS = 500

-- Bounds for the pkgs stages. The first completion against the mounted
-- nixpkgs tree pays nixd's cold evaluation of that tree in the guest
-- (measured ~2.7 s with the chunks already local, and the request must be
-- allowed to run that long in one piece), so its deadline and its
-- per-request slice are both far beyond the let-binding stages above.
-- Hover and the lib completion run after that evaluation and are warm,
-- but keep generous deadlines against a busy runner.
local PKGS_COMPLETION_TIMEOUT_MS = 180000
local PKGS_HOVER_TIMEOUT_MS = 60000
local LIB_COMPLETION_TIMEOUT_MS = 60000
local PKGS_REQUEST_SLICE_MS = 30000
local MESSAGES_TAIL_CHARS = 8000

-- The undefined variable the diagnostic stage plants, and the exact words
-- nixd reports for it (probe: "undefined variable `kwUndefinedVariable`").
local UNDEFINED_VARIABLE = "kwUndefinedVariable"

-- The let binding the definition and completion stages share: the binding
-- sits on line 2 (1-based), the use sites below it name it in full (the
-- definition stage) and by the prefix COMPLETE_PREFIX (the completion
-- stage, whose cursor stops right after that prefix).
local LET_BINDING_NAME = "kwLocalValue"
local LET_BINDING_LINE_ZERO_BASED = 1
local COMPLETE_PREFIX = "kwLocal"

-- The badly formatted small file and its nixfmt output, byte for byte: a
-- formatter that times out leaves the first form on disk, a working one
-- leaves the second.
local SMALL_FORMAT_INPUT_LINES = { "{a=1;b = [ 1 2   3 ];}" }
local SMALL_FORMAT_EXPECTED_LINES = {
  "{",
  "  a = 1;",
  "  b = [",
  "    1",
  "    2",
  "    3",
  "  ];",
  "}",
}

-- Appended to flake.nix's first line for the last stage: trailing
-- whitespace is a change any formatter removes and nothing else about the
-- file depends on, so a formatted save must restore the original bytes.
local FLAKE_TRAILING_WHITESPACE = "   "

-- Clock and result record shared by every stage.
local uv = vim.uv
local function now_ms()
  return uv.hrtime() / 1e6
end

local result = {
  checks = {
    nixdAttachesToFlake = false,
    undefinedVariableDiagnostic = false,
    goToDefinitionFindsLetBinding = false,
    completionOffersLetBinding = false,
    pkgsCompletionOffersHello = false,
    hoverOnPkgsHello = false,
    libCompletionOffersMkIf = false,
    formatOnSaveSmallFile = false,
    formatOnSaveFlake = false,
  },
  timings = {},
  details = {},
  environment = {
    uid = uv.getuid(),
    cwd = vim.fn.getcwd(),
  },
}

-- File helpers: fixture files are written before they are opened, so the
-- stage that opens a fixture also exercises the config's buffer handling;
-- the file a save stage writes is read back from disk, never from the
-- buffer, because the claim under test is what `:write` put there.
local function write_lines(path, lines)
  local handle = assert(io.open(path, "w"))
  for _, line in ipairs(lines) do
    handle:write(line .. "\n")
  end
  handle:close()
end

local function read_lines(path)
  local handle = io.open(path, "r")
  if handle == nil then
    return nil
  end
  local lines = {}
  for line in handle:lines() do
    table.insert(lines, line)
  end
  handle:close()
  return lines
end

local function edit_file(path)
  vim.cmd("edit " .. vim.fn.fnameescape(path))
  return vim.api.nvim_get_current_buf()
end

-- The nixd client the config attached to a buffer, if one has attached.
-- The test never creates a client of its own; absence here is a failure.
local function nixd_client(bufnr)
  for _, client in ipairs(vim.lsp.get_clients({ bufnr = bufnr })) do
    if client.name == "nixd" then
      return client
    end
  end
  return nil
end

local function wait_for_nixd(bufnr, timeout_ms)
  vim.wait(timeout_ms, function()
    return nixd_client(bufnr) ~= nil
  end, POLL_INTERVAL_MS)
  return nixd_client(bufnr)
end

-- Whether kw-init mounted the nixpkgs tree: the gate for the pkgs stages.
local has_pkgs_source = vim.fn.isdirectory(PKGS_SOURCE_DIR) == 1

-- One synchronous completion request at an explicit position, summarised
-- to labels. buf_request_sync waits the full slice for nixd's reply --
-- the cold nixpkgs evaluation included -- instead of abandoning the
-- request after REQUEST_TIMEOUT_MS and queueing another behind it the
-- way the let-binding stage polls. A nil reply means the slice ran out.
local function completion_labels_at(bufnr, line_zero_based, character)
  local reply = vim.lsp.buf_request_sync(bufnr, "textDocument/completion", {
    textDocument = { uri = vim.uri_from_bufnr(bufnr) },
    position = { line = line_zero_based, character = character },
    context = { triggerKind = 1 },
  }, PKGS_REQUEST_SLICE_MS)

  local labels = {}
  for _, entry in pairs(reply or {}) do
    if type(entry) == "table" and type(entry.result) == "table" then
      for _, item in ipairs(entry.result.items or entry.result) do
        if type(item) == "table" and item.label ~= nil then
          table.insert(labels, item.label)
        end
      end
    end
  end
  return labels
end

-- Polls completion at one position until `wanted` is among the labels or
-- the deadline passes; returns the last labels seen. Each attempt is one
-- synchronous slice, so a cold evaluation is paid once by the first
-- attempt rather than restarted by every retry.
local function wait_for_completion_label(bufnr, line_zero_based, character, wanted, timeout_ms)
  local deadline_ms = now_ms() + timeout_ms
  local labels = {}
  while now_ms() < deadline_ms do
    labels = completion_labels_at(bufnr, line_zero_based, character)
    if vim.tbl_contains(labels, wanted) then
      return labels, true
    end
    vim.wait(COMPLETION_RETRY_WAIT_MS, function()
      return false
    end, POLL_INTERVAL_MS)
  end
  return labels, false
end

-- Flattens a hover reply's contents (a markup string, a marked string, or
-- a list of either) into one searchable string.
local function flatten_hover_contents(value, parts)
  if type(value) == "string" then
    table.insert(parts, value)
  elseif type(value) == "table" then
    for _, nested in pairs(value) do
      flatten_hover_contents(nested, parts)
    end
  end
  return parts
end

-- The character offset just after `needle` on a 0-based line, for placing
-- a request at the end of a prefix: the plain find's 1-based start, plus
-- the needle's length.
local function end_of_needle(buf_lines, line_zero_based, needle)
  local start = buf_lines[line_zero_based + 1]:find(needle, 1, true)
  assert(start ~= nil, needle .. " not found on line " .. (line_zero_based + 1))
  return start + #needle - 1
end

-- Runs one stage, turning a Lua error into a recorded failure with the
-- error text, so a stage crash still fails by name instead of silently.
local function run_stage(check_name, stage)
  local ok, err = pcall(stage)
  if not ok then
    result.details[check_name .. "Error"] = tostring(err)
  end
end

-- Stage 1: nixd attaches wherever the config puts it, and the original
-- flake.nix lines are kept for the format stage to compare against. The
-- attach clock starts at the `:edit`, before any client can exist.
local original_flake_lines = read_lines(FLAKE_PATH)

run_stage("nixdAttachesToFlake", function()
  local edit_started_ms = now_ms()
  local flake_bufnr = edit_file(FLAKE_PATH)
  local client = wait_for_nixd(flake_bufnr, ATTACH_TIMEOUT_MS)
  result.timings.attachMs = math.floor(now_ms() - edit_started_ms)
  result.checks.nixdAttachesToFlake = client ~= nil
  result.details.attach = {
    clientAttached = client ~= nil,
    clientId = client and client.id or nil,
    supportsDefinition = client and client:supports_method("textDocument/definition", flake_bufnr) or false,
    supportsCompletion = client and client:supports_method("textDocument/completion", flake_bufnr) or false,
  }
end)

-- Stage 2: a fresh file naming an undefined variable earns a diagnostic
-- from nixd, and the first diagnostic's arrival is timed from the `:edit`.
run_stage("undefinedVariableDiagnostic", function()
  write_lines(DIAGNOSTIC_PATH, {
    "{",
    "  value = " .. UNDEFINED_VARIABLE .. ";",
    "}",
  })
  local edit_started_ms = now_ms()
  local diagnostic_bufnr = edit_file(DIAGNOSTIC_PATH)
  local got_diagnostic = vim.wait(DIAGNOSTIC_TIMEOUT_MS, function()
    return #vim.diagnostic.get(diagnostic_bufnr) > 0
  end, POLL_INTERVAL_MS)
  result.timings.firstDiagnosticMs = math.floor(now_ms() - edit_started_ms)

  local diagnostic_messages = {}
  local names_undefined_variable = false
  for _, diagnostic in ipairs(vim.diagnostic.get(diagnostic_bufnr)) do
    table.insert(diagnostic_messages, {
      message = diagnostic.message,
      severity = diagnostic.severity,
      source = diagnostic.source,
    })
    if diagnostic.message:find(UNDEFINED_VARIABLE, 1, true) ~= nil then
      names_undefined_variable = true
    end
  end

  result.checks.undefinedVariableDiagnostic = got_diagnostic and names_undefined_variable
  result.details.diagnostic = {
    path = DIAGNOSTIC_PATH,
    messages = diagnostic_messages,
  }
end)

-- Stage 3: go-to-definition on the use of a let binding resolves to the
-- binding's own line in the same file. The request goes to the client the
-- config attached; the cursor sits on the use, and the reply is polled
-- rather than slept for.
run_stage("goToDefinitionFindsLetBinding", function()
  write_lines(DEFINE_PATH, {
    "let",
    "  " .. LET_BINDING_NAME .. " = 42;",
    "in",
    LET_BINDING_NAME,
  })
  local define_bufnr = edit_file(DEFINE_PATH)
  local client = wait_for_nixd(define_bufnr, DEFINITION_TIMEOUT_MS)
  result.details.definition = { clientAttached = client ~= nil }
  if client == nil then
    return
  end

  vim.api.nvim_win_set_cursor(0, { 4, 0 })
  local deadline_ms = now_ms() + DEFINITION_TIMEOUT_MS
  local location = nil
  while location == nil and now_ms() < deadline_ms do
    local reply = nil
    local params = vim.lsp.util.make_position_params(0, client.offset_encoding)
    client:request("textDocument/definition", params, function(_err, response)
      reply = response
    end, define_bufnr)
    vim.wait(REQUEST_TIMEOUT_MS, function()
      return reply ~= nil
    end, POLL_INTERVAL_MS)

    local candidate = type(reply) == "table" and (reply[1] or reply) or nil
    if type(candidate) == "table" and candidate.uri ~= nil then
      local range = candidate.range or candidate.targetSelectionRange or candidate.targetRange
      if range ~= nil then
        location = {
          uri = candidate.uri,
          lineZeroBased = range.start.line,
          character = range.start.character,
        }
      end
    end
  end

  result.details.definition.location = location
  result.checks.goToDefinitionFindsLetBinding = location ~= nil
    and location.uri == "file://" .. DEFINE_PATH
    and location.lineZeroBased == LET_BINDING_LINE_ZERO_BASED
end)

-- Stage 4: completion at the end of a prefix offers the let binding it
-- prefixes. The request carries an explicit triggerKind (the cursor did
-- not move through a trigger the server could see), and requests repeat
-- until the binding appears or the deadline passes, because nixd indexes
-- a freshly opened buffer asynchronously.
run_stage("completionOffersLetBinding", function()
  write_lines(COMPLETE_PATH, {
    "let",
    "  " .. LET_BINDING_NAME .. " = 42;",
    "in",
    COMPLETE_PREFIX,
  })
  local complete_bufnr = edit_file(COMPLETE_PATH)
  local client = wait_for_nixd(complete_bufnr, COMPLETION_TIMEOUT_MS)
  result.details.completion = { clientAttached = client ~= nil, labels = {} }
  if client == nil then
    return
  end

  vim.api.nvim_win_set_cursor(0, { 4, #COMPLETE_PREFIX })
  local deadline_ms = now_ms() + COMPLETION_TIMEOUT_MS
  local labels = {}
  while now_ms() < deadline_ms do
    local reply = nil
    local params = vim.lsp.util.make_position_params(0, client.offset_encoding)
    params.context = { triggerKind = 1 }
    client:request("textDocument/completion", params, function(_err, response)
      reply = response
    end, complete_bufnr)
    vim.wait(REQUEST_TIMEOUT_MS, function()
      return reply ~= nil
    end, POLL_INTERVAL_MS)

    labels = {}
    if type(reply) == "table" then
      for _, item in ipairs(reply.items or reply) do
        if type(item) == "table" and item.label ~= nil then
          table.insert(labels, item.label)
        end
      end
    end
    result.details.completion.labels = labels
    if vim.tbl_contains(labels, LET_BINDING_NAME) then
      result.checks.completionOffersLetBinding = true
      return
    end
    vim.wait(COMPLETION_RETRY_WAIT_MS, function()
      return false
    end, POLL_INTERVAL_MS)
  end
end)

-- Stages 4b-4d: the nixpkgs tree, when the harness attached its disk.
-- One file carries all three probes -- a pkgs.hello use, a pkgs.hel
-- prefix and a lib.mkI prefix -- and the stages share its buffer, so the
-- cold nixpkgs evaluation nixd pays for the first completion is paid
-- once: the completion stage times it, hover and lib run warm after it.
-- With no disk attached every stage returns at once and leaves its check
-- false, which the host harness ignores (it expects these checks only
-- when it attached a pkgs disk).
local PKGS_FILE_LINES = {
  "{ pkgs, lib, ... }: {",
  "  helloPackage = pkgs.hello;",
  "  helPrefix = pkgs.hel;",
  "  mkPrefix = lib.mkI;",
  "}",
}
local PKGS_HELLO_LINE_ZERO_BASED = 1
local PKGS_HEL_LINE_ZERO_BASED = 2
local LIB_MK_LINE_ZERO_BASED = 3

local pkgs_bufnr = nil

-- Stage 4b: completion after `pkgs.hel` offers `hello`. This is the cold
-- request: nixd evaluates the whole mounted nixpkgs tree to answer it.
run_stage("pkgsCompletionOffersHello", function()
  result.details.pkgs = { sourcePresent = has_pkgs_source, sourceDir = PKGS_SOURCE_DIR }
  if not has_pkgs_source then
    return
  end

  write_lines(PKGS_PATH, PKGS_FILE_LINES)
  local started_ms = now_ms()
  pkgs_bufnr = edit_file(PKGS_PATH)
  local client = wait_for_nixd(pkgs_bufnr, PKGS_COMPLETION_TIMEOUT_MS)
  result.details.pkgsCompletion = { clientAttached = client ~= nil, labels = {} }
  if client == nil then
    return
  end

  local buf_lines = vim.api.nvim_buf_get_lines(pkgs_bufnr, 0, -1, false)
  local character = end_of_needle(buf_lines, PKGS_HEL_LINE_ZERO_BASED, "pkgs.hel")
  local labels, found = wait_for_completion_label(
    pkgs_bufnr, PKGS_HEL_LINE_ZERO_BASED, character, "hello", PKGS_COMPLETION_TIMEOUT_MS
  )
  result.timings.pkgsCompletionMs = math.floor(now_ms() - started_ms)
  result.details.pkgsCompletion.labels = labels
  result.checks.pkgsCompletionOffersHello = found
end)

-- Stage 4c: hover on `pkgs.hello` describes the hello package: its
-- contents name the ``hello-<version>`` derivation.
run_stage("hoverOnPkgsHello", function()
  if not has_pkgs_source then
    return
  end
  if pkgs_bufnr == nil then
    pkgs_bufnr = edit_file(PKGS_PATH)
  end
  local client = wait_for_nixd(pkgs_bufnr, PKGS_HOVER_TIMEOUT_MS)
  result.details.pkgsHover = { clientAttached = client ~= nil }
  if client == nil then
    return
  end

  -- The cursor character sits one past the `hello` word's first letter,
  -- still inside the attribute name hover resolves. The needle is
  -- `pkgs.hello`, not `hello`: the line's binding name (helloPackage)
  -- contains `hello` first, and hovering that asks nixd for an option,
  -- not a package.
  local buf_lines = vim.api.nvim_buf_get_lines(pkgs_bufnr, 0, -1, false)
  local pkgs_hello_start = buf_lines[PKGS_HELLO_LINE_ZERO_BASED + 1]:find("pkgs.hello", 1, true)
  assert(pkgs_hello_start ~= nil, "pkgs.hello not found in pkgs fixture")
  local position = {
    line = PKGS_HELLO_LINE_ZERO_BASED,
    character = pkgs_hello_start - 1 + #"pkgs." + 1,
  }

  local started_ms = now_ms()
  local deadline_ms = now_ms() + PKGS_HOVER_TIMEOUT_MS
  local hover_text = ""
  local found = false
  while now_ms() < deadline_ms and not found do
    local reply = vim.lsp.buf_request_sync(pkgs_bufnr, "textDocument/hover", {
      textDocument = { uri = vim.uri_from_bufnr(pkgs_bufnr) },
      position = position,
    }, PKGS_REQUEST_SLICE_MS)
    local parts = {}
    for _, entry in pairs(reply or {}) do
      if type(entry) == "table" and type(entry.result) == "table" then
        flatten_hover_contents(entry.result.contents, parts)
      end
    end
    hover_text = table.concat(parts, "\n")
    found = hover_text:find("hello-", 1, true) ~= nil
    if not found then
      vim.wait(COMPLETION_RETRY_WAIT_MS, function()
        return false
      end, POLL_INTERVAL_MS)
    end
  end
  result.timings.pkgsHoverMs = math.floor(now_ms() - started_ms)
  result.details.pkgsHover.text = hover_text
  result.checks.hoverOnPkgsHello = found
end)

-- Stage 4d: completion after `lib.mkI` offers `mkIf`, from the same
-- evaluated nixpkgs tree the pkgs stages populated.
run_stage("libCompletionOffersMkIf", function()
  if not has_pkgs_source then
    return
  end
  if pkgs_bufnr == nil then
    pkgs_bufnr = edit_file(PKGS_PATH)
  end
  local client = wait_for_nixd(pkgs_bufnr, LIB_COMPLETION_TIMEOUT_MS)
  result.details.libCompletion = { clientAttached = client ~= nil, labels = {} }
  if client == nil then
    return
  end

  local started_ms = now_ms()
  local buf_lines = vim.api.nvim_buf_get_lines(pkgs_bufnr, 0, -1, false)
  local character = end_of_needle(buf_lines, LIB_MK_LINE_ZERO_BASED, "lib.mkI")
  local labels, found = wait_for_completion_label(
    pkgs_bufnr, LIB_MK_LINE_ZERO_BASED, character, "mkIf", LIB_COMPLETION_TIMEOUT_MS
  )
  result.timings.libCompletionMs = math.floor(now_ms() - started_ms)
  result.details.libCompletion.labels = labels
  result.checks.libCompletionOffersMkIf = found
end)

-- Stage 5: a plain `:write` of a small, badly formatted new file. The
-- buffer is filled and written with no format command and no conform call
-- from the test, so format-on-save — cold formatter process and all —
-- carries the whole cost the clock measures.
run_stage("formatOnSaveSmallFile", function()
  local format_bufnr = edit_file(FORMAT_PATH)
  vim.api.nvim_buf_set_lines(format_bufnr, 0, -1, false, SMALL_FORMAT_INPUT_LINES)
  local write_started_ms = now_ms()
  vim.cmd("write")
  result.timings.formatSmallSaveMs = math.floor(now_ms() - write_started_ms)

  local written_lines = read_lines(FORMAT_PATH)
  result.details.formatSmall = {
    expected = SMALL_FORMAT_EXPECTED_LINES,
    written = written_lines,
  }
  result.checks.formatOnSaveSmallFile = vim.deep_equal(written_lines, SMALL_FORMAT_EXPECTED_LINES)
end)

-- Stage 6: a plain `:write` of flake.nix carrying only trailing whitespace
-- on its first line. A formatter that finishes inside the configured
-- timeout restores the original lines; one that times out writes the
-- whitespace to disk, and the comparison catches it. Only the first line
-- is touched, so the stage assumes nothing about the rest of the file.
run_stage("formatOnSaveFlake", function()
  local flake_bufnr = edit_file(FLAKE_PATH)
  local first_line = vim.api.nvim_buf_get_lines(flake_bufnr, 0, 1, false)[1]
  vim.api.nvim_buf_set_lines(flake_bufnr, 0, 1, false, { first_line .. FLAKE_TRAILING_WHITESPACE })

  local write_started_ms = now_ms()
  vim.cmd("write")
  result.timings.formatFlakeSaveMs = math.floor(now_ms() - write_started_ms)

  local written_lines = read_lines(FLAKE_PATH)
  result.details.formatFlake = {
    restoredOriginal = vim.deep_equal(written_lines, original_flake_lines),
    firstLineWritten = written_lines and written_lines[1] or nil,
    originalLineCount = original_flake_lines and #original_flake_lines or nil,
    writtenLineCount = written_lines and #written_lines or nil,
  }
  result.checks.formatOnSaveFlake = result.details.formatFlake.restoredOriginal
end)

-- The result file: :messages (trimmed to a tail) rides along so the host
-- can show nvim's own account of a failure without a second round trip.
result.details.messages = vim.api.nvim_exec2("messages", { output = true }).output:sub(-MESSAGES_TAIL_CHARS)

local result_handle = assert(io.open(RESULT_PATH, "w"))
result_handle:write(vim.json.encode(result))
result_handle:close()

vim.cmd("qa!")
