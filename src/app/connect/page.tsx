import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { Callout } from "@/components/ui/callout";
import { ConfirmInline } from "@/components/ui/confirm-inline";
import { CopyButton } from "@/components/ui/copy-button";
import { CopyText } from "@/components/ui/copy-text";
import { PageTitle, READING_WIDTH, Section } from "@/components/ui/section";
import { SettingsRow } from "@/components/ui/settings-row";
import { disconnectApp } from "@/lib/actions/connect";
import { cn } from "@/lib/cn";
import { getCurrentUser } from "@/lib/dal";
import { formatAgo, formatDate } from "@/lib/format";
import { mcpEnabled, resourceUrl } from "@/lib/mcp/config";
import { AI_APPS, type AiApp } from "@/lib/mcp/oauth/apps";
import { appName } from "@/lib/mcp/oauth/clients";
import { liveGrants, mayWrite, whyNot } from "@/lib/mcp/oauth/grants";
import { looksRegistered } from "@/lib/mcp/oauth/registration";
import { STAFF_BOT_ID, telegramBot } from "@/lib/mcp/oauth/telegram";
import { loginFor } from "@/lib/safe-next";

export const metadata: Metadata = { title: "Claude and ChatGPT" };

/**
 * How to use Freshlog from your own Claude or ChatGPT, and which of them can.
 *
 * What you connected comes first once there is something: that is what somebody
 * comes back for, and the steps are read once.
 */
export default async function ConnectPage() {
  if (!mcpEnabled()) notFound();
  const user = await getCurrentUser();
  if (!user) redirect(loginFor("/connect"));
  const no = whyNot(user);
  const grants = await liveGrants(user.id);
  const address = resourceUrl("full");
  const bot = telegramBot();

  return (
    <div className={cn(READING_WIDTH, "space-y-4")}>
      <PageTitle
        backHref="/settings"
        backLabel="Settings"
        title="Claude and ChatGPT"
        subtitle="Use Freshlog from your own Claude or ChatGPT: ask about your work there, or have it done. It acts as you and can do only what you can do here."
      />

      {no && <Callout tone="warn" title={no}>You can connect an app once it is.</Callout>}

      {grants.length > 0 && (
        <Section title="Connected apps">
          <ul className="divide-y divide-line">
            {grants.map((grant) => (
              <li key={grant.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="text-body font-medium text-ink wrap-anywhere">{appName(grant.clientHost)}</div>
                  {/* Two programs on one computer have the same line above, and only their own word to tell them apart. */}
                  {grant.clientName && (grant.clientId === STAFF_BOT_ID || looksRegistered(grant.clientId)) && (
                    <p className="text-xs text-muted-fg wrap-anywhere">
                      {grant.clientId === STAFF_BOT_ID ? grant.clientName : `Name it gives itself: ${grant.clientName}`}
                    </p>
                  )}
                  <p className="mt-0.5 text-xs text-muted-fg wrap-anywhere">
                    {mayWrite(grant.scope) ? "Looks things up and makes changes" : "Looks things up only"}
                    {" · "}
                    {grant.lastUsedAt ? `Last used ${formatAgo(grant.lastUsedAt)}` : "Not used yet"}
                    {" · "}
                    Connected {formatDate(grant.createdAt)}
                  </p>
                </div>
                <ConfirmInline
                  label="Disconnect"
                  question="It loses access at once. Nothing it did for you is undone."
                  confirmLabel="Yes, disconnect"
                  pendingLabel="Disconnecting…"
                  variant="quiet"
                  action={disconnectApp}
                  values={{ grantId: grant.id }}
                />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Your connector address">
        <div className="px-4 py-2 sm:px-5">
          <SettingsRow
            label="Address"
            description="The same for everybody. You sign in as yourself when you connect."
            control={
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 rounded-lg bg-fill px-3 py-2 text-sm text-ink wrap-anywhere">{address}</code>
                <CopyButton value={address} label="Copy address" />
              </div>
            }
          />
          <SettingsRow
            label="Short version"
            description="The same tools behind a shorter list, for the apps below that need it, or any that has trouble with the first."
            control={<CopyText value={resourceUrl("compact")} className="py-1 text-sm text-muted-fg wrap-anywhere" />}
          />
        </div>
      </Section>

      {/* Written for one person with a plan of their own: nobody here has an
          admin who adds it for them. Menus are named loosely where the products
          keep renaming them. */}
      <Section title="In Claude">
        <Steps>
          <li>On a computer, open claude.ai and go to Settings, then Connectors.</li>
          <li>Press Add custom connector. Name it Freshlog and paste the address above.</li>
          <li>Press Connect beside it. Freshlog opens: sign in with the Google account you use here.</li>
          <li>
            Check what Claude may do and press Connect. To have it do things for you too, tick Make changes for me
            first. Then ask it something, like “What&apos;s new in Freshlog?”
          </li>
        </Steps>
        <p className="px-4 pb-3 text-xs text-muted-fg sm:px-5">
          You do this once. It then works in Claude on your phone too. A free plan has room for one connector.
        </p>
      </Section>

      <Section title="In ChatGPT">
        <Steps>
          <li>On a computer, open chatgpt.com and go to Settings, then Apps or Connectors.</li>
          <li>
            Add a new one, name it Freshlog and paste the address above. If there is no button for it, look under
            Advanced and turn on Developer mode first.
          </li>
          <li>If it asks how you sign in, choose OAuth and leave the rest as it is.</li>
          <li>
            Sign in with the Google account you use here, check what ChatGPT may do and press Connect. To have it do
            things for you too, tick Make changes for me first.
          </li>
        </Steps>
        <p className="px-4 pb-3 text-xs text-muted-fg sm:px-5">
          Not every ChatGPT plan lets you add one. If yours doesn&apos;t, use Claude.
        </p>
      </Section>

      <Section title="In another AI app">
        <Steps>
          <li>In the app&apos;s settings, find where it adds a connector. It may be called an MCP server.</li>
          <li>
            Name it Freshlog and paste an address from above. {appList("full")} take the first one. {appList("compact")}{" "}
            take the short version.
          </li>
          <li>If it asks how you sign in, choose OAuth. Leave the client ID and secret empty.</li>
          <li>
            Sign in with the Google account you use here, check what it may do and press Connect. To have it do things
            for you too, tick Make changes for me first.
          </li>
        </Steps>
        <p className="px-4 pb-3 text-xs text-muted-fg sm:px-5">
          {AI_APPS.filter((app) => app.needs).map((app) => `${app.name} needs ${app.needs}. `)}
          Any other app that runs on your computer can connect the same way. One that runs on the web has to be named here.
        </p>
      </Section>

      {bot && (
        <Section title="In Telegram">
          <Steps>
            <li>
              Open{" "}
              <a href={`https://t.me/${bot}`} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:text-brand-dark">
                @{bot}
              </a>{" "}
              and press Start.
            </li>
            <li>Choose Connect Freshlog and open the link it gives you.</li>
            <li>
              Sign in with the Google account you use here, check what the bot may do and press Connect. To have it do
              things for you too, tick Make changes for me first.
            </li>
            <li>Press Open Telegram, then Start. Now write to it as you would to a colleague.</li>
          </Steps>
          <p className="px-4 pb-3 text-xs text-muted-fg sm:px-5">
            The link is yours alone. Never send it, or the code in it, to anybody.
          </p>
        </Section>
      )}
    </div>
  );
}

/** The apps that take this address, as a list in a sentence. The two with steps of their own are left out. */
const appList = (address: AiApp["address"]): string =>
  new Intl.ListFormat("en").format(
    AI_APPS.filter((app) => app.address === address && app.name !== "Claude" && app.name !== "ChatGPT").map((app) => app.name)
  );

function Steps({ children }: { children: React.ReactNode }) {
  return (
    <ol className="list-decimal space-y-2 px-4 py-3 pl-9 text-body text-muted-fg marker:font-semibold marker:text-ink sm:px-5 sm:pl-10">
      {children}
    </ol>
  );
}
