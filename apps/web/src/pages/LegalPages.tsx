import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import type { ReactNode } from "react";
import { Link } from "../router.js";

function LegalDocumentShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <article className="mx-auto w-full max-w-3xl rounded-2xl border-2 border-[#211915] bg-white p-6 shadow-[4px_4px_0_#211915] sm:p-8 lg:p-10">
      <header className="mb-8 border-b-2 border-[#211915]/10 pb-6">
        <p className="mb-2 inline-block rounded-full border-[1.5px] border-[#211915] bg-[#ffd641] px-3 py-0.5 text-xs font-semibold text-[#211915]">
          Private Beta Draft — Requires Operator Review Before Public Launch
        </p>
        <h1 className="sd-font-display text-3xl font-extrabold tracking-tight text-[#211915] sm:text-4xl">
          {title}
        </h1>
        <p className="mt-2 text-sm text-[#524640] sm:text-base">{subtitle}</p>
      </header>

      <div className="space-y-6 text-sm leading-relaxed text-[#211915] sm:text-[15px]">
        {children}
      </div>

      <footer className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-t-2 border-[#211915]/10 pt-5 text-sm font-semibold">
        <Link to="/" className="text-[#2441d5] hover:underline">
          Back to home
        </Link>
        <Link to="/privacy" className="text-[#211915] hover:underline">
          Privacy Policy
        </Link>
        <Link to="/terms" className="text-[#211915] hover:underline">
          Terms of Use
        </Link>
        <Link to="/contact" className="text-[#211915] hover:underline">
          Contact
        </Link>
      </footer>
    </article>
  );
}

function LegalSection({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h2 className="sd-font-display text-lg font-extrabold text-[#211915] sm:text-xl">
        {heading}
      </h2>
      {children}
    </section>
  );
}

export function PrivacyPage() {
  return (
    <LegalDocumentShell
      title="Privacy Policy"
      subtitle={`How ${APP_DISPLAY_NAME} collects, uses, protects, and deletes account and saved-link data.`}
    >
      <p className="rounded-lg border border-[#211915]/20 bg-[#fdf5e9] p-3.5 text-xs text-[#524640]">
        <strong>Operator details required before public launch:</strong>{" "}
        <code>[LEGAL_ENTITY_OR_OPERATOR_NAME]</code>, <code>[JURISDICTION]</code>, and{" "}
        <code>[OWNER_CONTACT_EMAIL]</code> must be supplied and reviewed for applicable privacy laws
        before unrestricted public registration opens.
      </p>

      <LegalSection heading="1. What data we store">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Account records:</strong> Your display name, email address, email verification
            status, account creation timestamp, password hash (scrypt — plaintext passwords are
            never stored), and active session metadata.
          </li>
          <li>
            <strong>Saved library data:</strong> URLs you save, titles, descriptions, categories,
            tags, personal notes, revisit reminders, extracted webpage text (when requested or
            eligible), AI enrichment suggestions (only if you opt in), and in-app notifications.
          </li>
          <li>
            <strong>Abuse-prevention records:</strong> Hashed rate-limit keys (IP addresses are
            hashed and not retained in plaintext rate-limit rows) and short-lived verification /
            reset / unsubscribe token hashes.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="2. Security model and what we do not claim">
        <p>
          Data is protected in transit using HTTPS/TLS and isolated per account at the application
          and PostgreSQL Row-Level Security layers.{" "}
          <strong>
            {APP_DISPLAY_NAME} is not end-to-end encrypted and does not provide anonymity.
          </strong>{" "}
          Server-side processing is required to store, search, extract webpages, deliver reminders,
          and optionally enrich saved links.
        </p>
      </LegalSection>

      <LegalSection heading="3. Owner administrative visibility">
        <p>
          The application operator may view a read-only account directory containing only registered
          email addresses, account creation timestamps, verification status, and aggregate user
          counts. The operator dashboard cannot access saved links, personal notes, reminders,
          private notifications, passwords, session tokens, or AI enrichment content.
        </p>
      </LegalSection>

      <LegalSection heading="4. Third-party infrastructure and optional processors">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Hosting &amp; Database:</strong> Application hosting on Render (Singapore) and
            PostgreSQL storage on Neon. Free-tier infrastructure is used during private beta.
          </li>
          <li>
            <strong>Transactional email (Brevo):</strong> Used solely for account verification,
            password reset, and optional reminder emails you enable. Reminder emails include the
            saved link&apos;s title, website hostname, a short description when available, and the
            scheduled due time — private notes are never included. Brevo processes email content
            required for delivery, and delivered messages may be visible to your email provider or
            anyone with access to your inbox. You can disable reminder emails or unsubscribe at any
            time. Unnecessary open and click tracking are disabled where supported by provider
            settings.
          </li>
          <li>
            <strong>Optional AI enrichment (Groq):</strong> Disabled unless you explicitly opt in.
            When enabled, only relevant webpage metadata/text for the selected resource is sent.
            Personal notes, email addresses, passwords, and authentication tokens are never sent to
            the AI provider.
          </li>
          <li>
            <strong>No advertising or third-party trackers:</strong> {APP_DISPLAY_NAME} does not run
            advertising networks, cross-site analytics trackers, or session-replay scripts.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="5. Cookies">
        <p>
          {APP_DISPLAY_NAME} uses strictly necessary <code>HttpOnly</code>,{" "}
          <code>SameSite=Lax</code> session cookies (marked <code>Secure</code> over HTTPS) solely
          to keep you signed in. No advertising or tracking cookies are set.
        </p>
      </LegalSection>

      <LegalSection heading="6. Data deletion and retention">
        <p>
          You can permanently delete your account and associated library data from Account Settings.
          Deleted sessions, tokens, resources, notes, reminders, and notifications are removed from
          the active database immediately. Expired sessions, verification tokens, and aged terminal
          background jobs are purged periodically by scheduled cleanup tasks. Any encrypted backups
          created by the operator rotate out on the operator&apos;s backup schedule.
        </p>
      </LegalSection>
    </LegalDocumentShell>
  );
}

export function TermsPage() {
  return (
    <LegalDocumentShell
      title="Terms of Use"
      subtitle={`Conditions for using ${APP_DISPLAY_NAME} during its restricted private beta.`}
    >
      <p className="rounded-lg border border-[#211915]/20 bg-[#fdf5e9] p-3.5 text-xs text-[#524640]">
        <strong>Operator details required before public launch:</strong>{" "}
        <code>[LEGAL_ENTITY_OR_OPERATOR_NAME]</code> and <code>[JURISDICTION]</code> must be
        finalised and reviewed before public release.
      </p>

      <LegalSection heading="1. Private beta service">
        <p>
          {APP_DISPLAY_NAME} is currently offered as a restricted, zero-cost private beta. Access
          requires authorisation on the operator&apos;s beta allowlist and may be paused, modified,
          or withdrawn while the service evolves.
        </p>
      </LegalSection>

      <LegalSection heading="2. Availability and free-tier limitations">
        <p>
          Because the private beta runs on free-tier cloud infrastructure, there is no guaranteed
          uptime or SLA. Cold starts, scheduled-job delays, temporary suspension when provider
          quotas are reached, or brief maintenance interruptions may occur. Do not rely on the
          private beta as the sole backup copy of irreplaceable data.
        </p>
      </LegalSection>

      <LegalSection heading="3. Acceptable use">
        <p>You agree not to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            Use the service to probe internal networks, abuse webpage extraction, bypass quotas, or
            interfere with other accounts.
          </li>
          <li>
            Attempt unauthorized access to administrative endpoints, other users&apos; data, or
            underlying infrastructure.
          </li>
          <li>Upload or link unlawful content in violation of applicable laws.</li>
        </ul>
      </LegalSection>

      <LegalSection heading="4. Your content">
        <p>
          You retain ownership of the notes, organisation metadata, and links you store in{" "}
          {APP_DISPLAY_NAME}. You grant us only the limited permission needed to store, search,
          display, and process that data at your request to operate the service.
        </p>
      </LegalSection>

      <LegalSection heading="5. Termination and deletion">
        <p>
          You may delete your account at any time in Account Settings. We may suspend or revoke
          access for accounts that violate these terms or pose security risks to the service.
        </p>
      </LegalSection>
    </LegalDocumentShell>
  );
}

export function ContactPage() {
  return (
    <LegalDocumentShell
      title="Contact"
      subtitle={`How to reach the ${APP_DISPLAY_NAME} operator for private-beta support, privacy inquiries, or security reports.`}
    >
      <LegalSection heading="Operator contact">
        <p>Support and privacy contact details will be published here before public launch:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Operator:</strong> <code>[LEGAL_ENTITY_OR_OPERATOR_NAME]</code>
          </li>
          <li>
            <strong>Email:</strong> <code>[OWNER_CONTACT_EMAIL]</code>
          </li>
          <li>
            <strong>Jurisdiction:</strong> <code>[JURISDICTION]</code>
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="What not to send">
        <p>
          Never email passwords, verification tokens, password-reset links, session cookies, or
          private API keys. The operator will never ask for your password.
        </p>
      </LegalSection>

      <LegalSection heading="Account deletion requests">
        <p>
          Signed-in users can delete their own account immediately under{" "}
          <Link
            to="/settings/delete-account"
            className="font-semibold text-[#2441d5] hover:underline"
          >
            Settings → Delete account
          </Link>
          .
        </p>
      </LegalSection>
    </LegalDocumentShell>
  );
}
