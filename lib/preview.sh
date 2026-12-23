#!/usr/bin/env bash
# lib/preview.sh — find a PR's preview deployment and refuse unsafe URLs. Source this; don't execute.
# Shared by pr-qa and pr-demo. Callers set: repo, url_template, allow_suffixes (space-separated host suffixes).

# Slugify a branch name the way Vercel does for {branch} in preview_url_template (lowercase,
# non-alphanumerics collapsed to '-'). Best-effort — deployment-status lookup is the reliable path.
slugify(){ printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]\{1,\}/-/g; s/^-//; s/-$//'; }

# SSRF guard: a deployment status' environment_url is data from a third party (the deploy provider,
# influenced by the PR). Only https:// on a public host may become a QA target — reject any other
# scheme, and reject loopback / private / link-local / cloud-metadata hosts so a hostile
# environment_url can't turn the QA box into an internal-network probe. Optional preview_url_allow
# (list of host suffixes) tightens it further to the known preview domains.
preview_url_ok(){ # url -> 0 ok / 1 reject (reason on stderr)
  local url="$1" host
  case "$url" in https://*) : ;; *) echo "not https" >&2; return 1;; esac
  host="${url#https://}"; host="${host%%/*}"; host="${host%%\?*}"; host="${host%%#*}"
  # Strip userinfo (user:pass@…) FIRST — else 'user:pass@127.0.0.1' parses to host 'user' and the
  # loopback address sails through. Strip to the last '@' so the real authority remains.
  host="${host##*@}"
  # Bracketed IPv6 authority ([::1], [fe80::…]) — reject before any ':' port-stripping.
  case "$host" in \[*) echo "ipv6 literal not allowed" >&2; return 1;; esac
  host="${host%%:*}"   # strip :port
  host="${host%.}"     # strip a trailing dot ('127.0.0.1.' / 'localhost.') that dodges the guards
  host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
  case "$host" in
    ''|localhost|*.localhost|*.local|*.internal) echo "local host" >&2; return 1;; esac
  case "$host" in *[!a-z0-9.-]*) echo "invalid host chars" >&2; return 1;; esac
  # Reject bare-integer / hex / octal IP encodings (2130706433, 0x7f000001, 017700000001) and any
  # single-label host: a real preview host is a dotted FQDN, and a dotted-quad is range-checked
  # below. Anything with no dot can't be canonicalized by a string check, so refuse it.
  case "$host" in *.*) : ;; *) echo "single-label / numeric host — refused" >&2; return 1;; esac
  # IPv4 literal → block loopback/private/link-local/CGNAT/metadata ranges.
  case "$host" in
    127.*|10.*|192.168.*|169.254.*|0.*|100.6[4-9].*|100.[7-9][0-9].*|100.1[0-1][0-9].*|100.12[0-7].*) echo "private/loopback ip" >&2; return 1;;
    172.1[6-9].*|172.2[0-9].*|172.3[0-1].*) echo "private ip" >&2; return 1;;
  esac
  # preview_url_allow (host-suffix allowlist) is REQUIRED — pr-qa only ever drives an explicit set
  # of known public preview domains. Empty ⇒ refuse everything (fail closed). This is the primary
  # containment; the range checks above are defense-in-depth. (DNS rebinding of an allowlisted host
  # and browser redirect-following are network-layer residuals — see DESIGN §5d.)
  [ -n "$allow_suffixes" ] || { echo "preview_url_allow is not set (required for pr-qa)" >&2; return 1; }
  local s ok=1
  for s in $allow_suffixes; do case "$host" in *"$s") ok=0; break;; esac; done
  [ "$ok" = 0 ] || { echo "host not in preview_url_allow" >&2; return 1; }
  return 0
}

# Resolve the PR's preview URL: prefer the newest successful deployment status for the head SHA
# (Vercel/Netlify/Cloudflare all publish environment_url there), else the operator's template.
resolve_preview(){ # sha branch [pr] -> url or empty  (returns only URLs that PASS preview_url_ok)
  local sha="$1" branch="$2" pr="${3:-}" url=""
  local dep_ids; dep_ids="$(gh api "repos/$repo/deployments?sha=$sha&per_page=5" --jq '.[].id' 2>/dev/null)"
  local id
  for id in $dep_ids; do
    url="$(gh api "repos/$repo/deployments/$id/statuses?per_page=10" \
      --jq '[.[] | select(.state=="success") | .environment_url // empty] | map(select(. != "")) | first // empty' 2>/dev/null)"
    # Validate here so an invalid/hostile deployment URL is skipped and we keep looking (then fall
    # through to the template) rather than rejecting the whole request on the first bad one.
    [ -n "$url" ] && preview_url_ok "$url" 2>/dev/null && { printf '%s' "$url"; return 0; }
  done
  if [ -n "$url_template" ]; then
    url="${url_template//\{branch\}/$(slugify "$branch")}"
    # {pr} is the PR number, as in Netlify's deploy-preview-{pr}--site.netlify.app. Without one, no template URL.
    case "$url" in *'{pr}'*) [[ "$pr" =~ ^[0-9]+$ ]] || return 1; url="${url//\{pr\}/$pr}";; esac
    preview_url_ok "$url" 2>/dev/null && { printf '%s' "$url"; return 0; }
  fi
  return 1
}
