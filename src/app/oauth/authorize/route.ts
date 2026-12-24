import { redirect } from "next/navigation";

import { INACTIVE } from "@/lib/api/v1/respond";
import { signIn } from "@/lib/auth";
import { getCurrentUser } from "@/lib/dal";
import { mcpEnabled, mcpOrigin, SCOPE } from "@/lib/mcp/config";
import { endGrant, issueAuthCode, mayConnect, writeGrantsWith } from "@/lib/mcp/oauth/grants";
import { notHere } from "@/lib/mcp/oauth/metadata";
import { consentPage, problemPage } from "@/lib/mcp/oauth/page";
import { answerUrl, checkAuthorize, formToken, formTokenHolds, refusedOutright } from "@/lib/mcp/oauth/request";
import { loginFor, safeNext } from "@/lib/safe-next";

// Reads the session and the database on every request; never prerender. On
// Render the SQLite disk only exists at runtime.
export const dynamic = "force-dynamic";

/** Never kept: it carries a code, or a refusal meant for one request. */
const seeOther = (location: string) =>
  new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });

/**
 * Who the WEBSITE has signed in. `getCurrentUser` answers for a bearer token
 * too, and a token is not a person at a browser: if one could agree here, a
 * stolen phone token could connect an app that outlives it.
 */
const personAtBrowser = async (request: Request) =>
  request.headers.has("authorization") ? null : getCurrentUser();

/**
 * Where an AI app sends a person to be asked whether it may act for them.
 *
 * Signed out, they sign in as they would to any page and come back to this very
 * address. Signed in, they are always asked: a session is proof of who somebody
 * is, not of what they agreed to, so nothing is ever approved on its own.
 */
export async function GET(request: Request) {
  if (!mcpEnabled()) return notHere();
  const url = new URL(request.url);
  const outright = refusedOutright(url.searchParams);
  if (outright) return problemPage(outright);

  // "Use another account": Google's account chooser, whoever is signed in. The
  // way back leaves the word out, or it would ask for ever.
  if (url.searchParams.has("prompt")) {
    const prompt = url.searchParams.get("prompt");
    url.searchParams.delete("prompt");
    if (prompt === "select_account") {
      return signIn("google", { redirectTo: url.pathname + url.search }, { prompt: "select_account" });
    }
  }
  const here = url.pathname + url.search;

  const user = await personAtBrowser(request);
  if (!user) {
    // An address the login page would drop leaves the person on their home page
    // wondering what happened, so it is said here instead.
    if (!safeNext(here)) return problemPage("The app sent a request that is too long to follow. Try connecting again.");
    redirect(loginFor(here));
  }

  // Before the app is looked up: anybody can sign up, and an account nobody has
  // approved must not be able to send this server asking for documents.
  const switchTo = `${url.pathname}?${new URLSearchParams([...url.searchParams, ["prompt", "select_account"]])}`;
  if (!mayConnect(user)) return problemPage(INACTIVE, { status: 403, switchTo });

  const checked = await checkAuthorize(url.searchParams, user.id);
  if (!checked.ok) return "page" in checked ? problemPage(checked.page) : seeOther(checked.redirect);
  return consentPage(checked.request, user, {
    action: here,
    token: formToken(user.id, checked.request),
    switchTo,
    canChangeAlready: (await writeGrantsWith(user.id, checked.request.client)).length > 0,
  });
}

/** The person's answer. Everything is checked again: the address is the browser's to send, as it was the first time. */
export async function POST(request: Request) {
  if (!mcpEnabled()) return notHere();
  const url = new URL(request.url);
  const outright = refusedOutright(url.searchParams);
  if (outright) return problemPage(outright);

  const origin = request.headers.get("origin");
  if (origin !== null && origin !== mcpOrigin()) return problemPage(ASK_AGAIN, { status: 403 });
  const user = await personAtBrowser(request);
  if (!user) return problemPage(ASK_AGAIN, { status: 403 });
  if (!mayConnect(user)) return problemPage(INACTIVE, { status: 403 });

  const checked = await checkAuthorize(url.searchParams, user.id);
  if (!checked.ok) return "page" in checked ? problemPage(checked.page) : seeOther(checked.redirect);
  const asked = checked.request;

  const form = await request.formData().catch(() => null);
  if (!form || !formTokenHolds(String(form.get("token") ?? ""), user.id, asked)) return problemPage(ASK_AGAIN, { status: 403 });

  // Only the word "allow" is a yes. A form that says neither is not one we drew.
  if (form.get("decision") !== "allow") {
    return seeOther(answerUrl(asked.redirectUri, { error: "access_denied", state: asked.state }));
  }

  const code = await issueAuthCode({
    userId: user.id,
    clientId: asked.client.id,
    clientHost: asked.client.host,
    clientName: asked.client.name,
    redirectUri: asked.redirectUri,
    challenge: asked.challenge,
    resource: asked.resource,
    // The box can only take away: an app that did not ask to make changes does
    // not get to because somebody added a field.
    scope: asked.asksToWrite && form.get("write") === "1" ? `${SCOPE.READ} ${SCOPE.WRITE}` : SCOPE.READ,
  });
  // The box is only on the page when there is one to end. Left out, nothing is
  // ended: the same app may be on two computers.
  if (form.get("end_earlier") === "1") {
    for (const grant of await writeGrantsWith(user.id, asked.client)) await endGrant(user.id, grant.id);
  }
  return seeOther(answerUrl(asked.redirectUri, { code, state: asked.state }));
}

const ASK_AGAIN = "This page was open too long, or your account changed. Go back to the app and connect again.";
