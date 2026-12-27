import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { UploadDropForm } from "@/components/forms/upload-drop-form";
import { Callout } from "@/components/ui/callout";
import { PageTitle, READING_WIDTH, Section } from "@/components/ui/section";
import { cn } from "@/lib/cn";
import { getCurrentUser } from "@/lib/dal";
import { mcpEnabled } from "@/lib/mcp/config";
import { UPLOAD_PURPOSES } from "@/lib/mcp/upload-purposes";
import { UPLOAD_GONE, uploadFor, uploadPath } from "@/lib/mcp/uploads";
import { loginFor } from "@/lib/safe-next";

export const metadata: Metadata = { title: "Upload a picture" };

/** Where a person drops the picture their Claude or ChatGPT asked for (src/lib/mcp/uploads.ts). */
export default async function UploadPage({ params }: { params: Promise<{ id: string }> }) {
  if (!mcpEnabled()) notFound();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(loginFor(uploadPath(id)));
  const upload = await uploadFor(user.id, id);

  return (
    <div className={cn(READING_WIDTH, "space-y-4")}>
      <PageTitle
        title="Upload a picture"
        subtitle="Your AI app asked for this. It can be used once, and only for you."
      />
      {!upload ? (
        <Callout tone="warn">{UPLOAD_GONE}</Callout>
      ) : upload.state === "used" ? (
        <Callout>This picture has been used. Ask your AI app for a new link to send another.</Callout>
      ) : (
        <Section title={upload.label}>
          <div className="px-4 py-3 sm:px-5">
            <UploadDropForm
              uploadId={upload.id}
              purpose={upload.purpose}
              purposeName={UPLOAD_PURPOSES[upload.purpose].name}
              ready={upload.state === "ready"}
            />
          </div>
        </Section>
      )}
    </div>
  );
}
