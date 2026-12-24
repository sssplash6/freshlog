import { notFound } from "next/navigation";

import {
  CopyLink,
  PartnerDetailsForm,
  PartnerEmailsForm,
  PartnerMentorsForm,
} from "@/components/forms/partner-settings-forms";
import { EmptyState } from "@/components/ui/empty-state";
import { PageTitle, Section } from "@/components/ui/section";
import { requirePlatformAdmin } from "@/lib/dal";
import { normalizeSlug } from "@/lib/partner-feedback";
import { partnerSettingsData } from "@/lib/screens/partners";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Partner settings" };

/**
 * Everything a partner's form needs before it is handed out: its name and
 * on/off, its links, the students' emails, the school staff who may read the
 * feedback, and the mentors to rate.
 */
export default async function PartnerSettingsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  await requirePlatformAdmin();

  const slug = normalizeSlug((await params).slug);
  const settings = slug ? await partnerSettingsData({ slug }) : null;
  if (!settings) notFound();
  const { partner, ticked, mentors, links } = settings;

  return (
    <div className="space-y-4">
      <PageTitle
        backHref={`/partners/${partner.slug}`}
        backLabel={partner.name}
        title={`${partner.name} settings`}
      />

      <Section title="Details">
        <PartnerDetailsForm
          partnerId={partner.id}
          name={partner.name}
          active={partner.active}
        />
      </Section>

      <Section
        title="Links"
        caption={partner.active ? undefined : "The form is off; these links answer not found."}
      >
        <ul className="divide-y divide-line">
          {links.map((l) => (
            <li key={l.url} className="space-y-1 px-4 py-3 sm:px-5">
              <p className="text-body font-medium text-ink">{l.label}</p>
              <p className="text-xs text-muted-fg">{l.hint}</p>
              <CopyLink url={l.url} />
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Students" count={partner.students.length}>
        <PartnerEmailsForm partnerId={partner.id} emails={partner.students} />
      </Section>

      <Section
        title="Staff"
        count={partner.staff.length}
        caption="Read every rating at the staff view. Being a student here is not enough."
      >
        <PartnerEmailsForm partnerId={partner.id} emails={partner.staff} list="staff" />
      </Section>

      <Section title="Mentors" count={ticked.size}>
        {mentors.length === 0 ? (
          <EmptyState framed={false} title="No mentors">
            Nobody can act as a mentor yet.
          </EmptyState>
        ) : (
          <PartnerMentorsForm partnerId={partner.id} mentors={mentors} />
        )}
      </Section>
    </div>
  );
}
