import { A, Cards, DataTable, Note, REPO, Section, SitePage, Toc } from '../Site';
import { Figure, IsolationDiagram } from '../Diagrams';

/* --------------------------------------------------------------- Security */

export function SecurityPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/security" signedIn={signedIn} eyebrow="Security" title="Built so one event can't see another."
      lede={<p>Conspectus handles research telemetry that can include the movements of people and equipment. This page explains, in plain language, how it is protected. It describes only what is implemented and tested today.</p>}>
      <Toc items={[['accounts', 'Accounts'], ['access', 'Access control'], ['isolation', 'Isolated events'], ['devices', 'Device credentials'], ['transport', 'Encrypted connections'], ['protection', 'Resource protection'], ['deletion', 'Automated destruction'], ['practice', 'Engineering practice'], ['limits', 'Limits'], ['report', 'Reporting']]} />

      <Section id="accounts" title="Signing in without passwords">
        <div className="site-prose">
          <p>There are no passwords to steal or reuse. You sign in with a <strong>one-time code sent to your email</strong>. Codes expire after a few minutes, work once, and lock after repeated wrong attempts; sign-in requests are rate-limited. Conspectus stores only a one-way hash of each code and of each session, so a copy of the database would not let anyone sign in as you. Session cookies are not readable by page scripts, are restricted to the app's own address, and are sent only over HTTPS in production.</p>
        </div>
      </Section>

      <Section id="access" title="Who can see what" band>
        <Cards items={[
          ['Owner', 'Creates the event, manages the team, devices and exports, and can destroy the event early.'],
          ['Administrator', 'Helps run the event: devices, schema, alerts and geofences, within limits set by the owner.'],
          ['Observer', 'Watches the live picture and alerts. Cannot export raw data or see device credentials.'],
          ['Everyone else', 'Nothing. To anyone who isn’t a member, a private event doesn’t exist: they get “not found”.'],
        ]} cols={2} />
        <p className="site-prose">Every request to an event is checked on the server against your role; the interface hiding a button is never the only protection. Team changes are recorded in an audit log. Platform operators see account emails and event metadata (names, schedules, sizes) for running the service, but the application gives them no view of your telemetry.</p>
      </Section>

      <Section id="isolation" title="Every event in its own environment">
        <Figure caption="Each event has its own database, processing worker, storage volume and private network. Event networks have no internet access and no route to each other.">
          <IsolationDiagram />
        </Figure>
        <div className="site-prose">
          <p>Most platforms keep every customer's data in one shared database and rely on application code to keep it apart. Conspectus goes further: each event gets a <strong>separate database server, worker, storage volume, private network and credentials</strong>. An automated test tries to reach one event from another through the API, with another event's device credentials, and over the network, and must fail every time. Event containers run without elevated privileges and with strict resource limits, and the part of the system that creates them accepts no user-supplied settings.</p>
        </div>
      </Section>

      <Section id="devices" title="Device credentials" band>
        <div className="site-prose">
          <p>Each device gets its own random token, shown once. Tokens are stored only as hashes, inside the event's own database, so a token can never work for another event. You can revoke or rotate a device's token at any time; connected devices are disconnected within seconds. Enrollment tokens and QR codes for self-registration are limited in number and time. Tokens are never placed in URLs, so they don't end up in browser history or logs, and they are never included in exports.</p>
        </div>
      </Section>

      <Section id="transport" title="Encrypted connections">
        <DataTable head={['Connection', 'Protection']} rows={[
          ['Web app and REST ingestion', 'HTTPS with a publicly trusted certificate, TLS 1.2 or newer, HSTS'],
          ['WebSocket ingestion and live dashboards', 'Secure WebSockets (wss://); dashboards also check the requesting site'],
          ['MQTT', 'MQTT over TLS (mqtts://) on its own port'],
          ['Email sign-in codes', 'Delivered through an email provider over an encrypted connection'],
          ['Event database credentials', 'Generated per event and stored encrypted (AES-256-GCM)'],
        ]} />
      </Section>

      <Section id="protection" title="Protecting shared resources" band>
        <Cards items={[
          ['Fair use of capacity', 'Each event has its own reserved ingestion rate and storage quota, so one event cannot take capacity reserved by another.'],
          ['Limits on input', 'Request sizes, batch sizes, message depth and upload rates are capped, and every message is validated against your schema.'],
          ['Tested with hostile input', 'An adversarial test suite sends malformed, oversized and malicious payloads to every surface. It found and fixed a real crash before launch.'],
          ['Graceful pressure', 'When resources run low, ingestion slows or pauses with a retry instruction rather than losing data: devices keep buffering.'],
        ]} cols={2} />
      </Section>

      <Section id="deletion" title="Automated event destruction">
        <div className="site-prose">
          <p>48 hours after an event ends, its whole environment is destroyed automatically: database, worker, storage volume, network and credentials. Each removal is checked, and you receive a <strong>digitally signed deletion receipt</strong> that can be verified independently with the published public key. Research data is never included in backups.</p>
          <p>The receipt is honest about its scope: removing storage deletes the files, but it is not a forensic wipe of the underlying disk, and the receipt says so.</p>
        </div>
      </Section>

      <Section id="practice" title="Engineering practice" band>
        <Cards items={[
          ['Open source', 'The code is public, so anyone can review how data is handled.'],
          ['Secret scanning', 'Every change is scanned for accidentally committed secrets.'],
          ['Dependency and image scanning', 'Known vulnerabilities in dependencies and the production image are scanned and fixed; a software bill of materials is produced.'],
          ['Threat model', 'A written threat model lists assets, attackers, trust boundaries and the control for each threat.'],
          ['Hardened server', 'Key-only remote access, a host firewall that exposes only the public services, automatic security updates.'],
          ['No secrets in logs', 'Logs never contain telemetry, tokens or sign-in codes; tests check this.'],
        ]} />
      </Section>

      <Section id="limits" title="What Conspectus does not claim">
        <ul className="site-prose">
          <li>No certification or compliance audit (such as SOC 2 or ISO 27001) has been performed.</li>
          <li>Deleted data is removed, not forensically erased.</li>
          <li>Anyone with administrative access to the server itself could read data on it; access to the server is tightly restricted.</li>
          <li>The service runs on a single server during the beta; there is no dedicated DDoS protection beyond the hosting provider's network.</li>
        </ul>
      </Section>

      <Section id="report" title="Reporting a vulnerability" band>
        <p className="site-prose">Please report security issues privately through <a href={`${REPO}/security/advisories/new`} rel="noreferrer">GitHub Security Advisories</a> on the repository, not in public issues. Technical detail for reviewers: <a href={`${REPO}/blob/main/SECURITY.md`} rel="noreferrer">SECURITY.md</a> and the <a href={`${REPO}/blob/main/docs/THREAT-MODEL.md`} rel="noreferrer">threat model</a>.</p>
      </Section>
    </SitePage>
  );
}

/* ---------------------------------------------------------------- Privacy */

const UPDATED = '3 December 2026';

export function PrivacyPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/privacy" signedIn={signedIn} eyebrow="Privacy" title="Privacy"
      lede={<p>What Conspectus collects, why, how long it keeps it, and how your research data is exported and deleted. This page describes how the software actually behaves during the free beta. Last updated {UPDATED}.</p>}>
      <Note title="About this notice">This notice describes how the service actually behaves. It has not been reviewed by a lawyer, and it makes no claim of compliance with any specific privacy law or regulation.</Note>
      <Toc items={[['summary', 'Summary'], ['collect', 'What is collected'], ['research', 'Research data'], ['public', 'Public and private events'], ['retention', 'Retention and deletion'], ['third', 'Service providers'], ['browser', 'Cookies and storage'], ['rights', 'Your choices'], ['changes', 'Changes']]} />

      <Section id="summary" title="In short">
        <Cards items={[
          ['Minimal account data', 'An email address to sign you in. No passwords, no payment details, no advertising or analytics trackers.'],
          ['Your research is yours', 'You own the telemetry your devices send. Conspectus processes it only to run your event and never sells or analyses it for its own purposes.'],
          ['Deleted on schedule', 'Each event’s environment, including all its research data, is destroyed 48 hours after the event ends, with a signed receipt.'],
        ]} />
      </Section>

      <Section id="collect" title="What is collected, and why" band>
        <DataTable head={['Information', 'Why', 'How long']} rows={[
          ['Your email address and sign-in times', 'To create your account, sign you in with codes, and send event notifications', 'While your account exists'],
          ['Sign-in codes and sessions', 'To sign you in; only one-way hashes are stored', 'Codes expire after 10 minutes; sessions after 7 days on the website and 30 days in the iPhone app, or when you sign out'],
          ['Event details (name, description, schedule, map area, expected devices)', 'To schedule, provision and run your event and to show it in your dashboard', 'Kept with your account after the event is destroyed, as a record next to its deletion receipt'],
          ['Collaborator email addresses you invite', 'To send the invitation and grant access', 'While the membership or account exists'],
          ['Your phone\'s location, only if you choose to share it from the iPhone app', 'To show you as a device on that event\'s map, with the name you choose; the event\'s owner and team see it. Sent at the event\'s reporting interval while the event is live, including when the app is in the background, until you stop, the owner turns sharing off, you are removed from the event or the event ends', 'Positions already shared stay with that event, like any device\'s data, until the event is destroyed'],
          ['Deletion receipts and an audit log of actions', 'Proof of deletion; security and accountability for changes to events and teams', 'While your account exists; after account deletion, kept without your email address'],
          ['Feedback you send', 'To answer and improve the service; optional technical diagnostics (such as browser version and the page path) are shown to you before sending', 'Until handled; kept for service improvement'],
          ['Rate-limiting counters', 'To prevent abuse of sign-in and ingestion; email addresses and IP addresses are hashed', 'Minutes to hours'],
          ['Server logs', 'To operate and secure the service; they record technical request data such as route, status and timing, and may include IP addresses. They never include telemetry, tokens or sign-in codes', 'Rotated automatically by size'],
        ]} />
      </Section>

      <Section id="research" title="Research data and ownership">
        <div className="site-prose">
          <p><strong>You own your research data.</strong> Telemetry, device names, schemas, geofences, alerts, annotations, analytics results and reports belong to you (or to your institution, according to your own arrangements). Conspectus acts on your instructions: it stores and processes this data only to provide your event's features, such as the live map, alerts, playback, analytics, reports and exports.</p>
          <p>Research data is stored only in your event's own database, separate from every other event. Platform operators have no view of it in the application. It is not used to train models, not analysed for Conspectus's own purposes, not sold and not shared, except as described under service providers below.</p>
          <p>Telemetry can be personal data, for example GPS positions of people carrying trackers. You are responsible for having a lawful basis, the consent or approvals your study requires, and for not collecting more than you need. See the <A to="/terms">Terms</A>.</p>
        </div>
      </Section>

      <Section id="public" title="Public and private events" band>
        <div className="site-prose">
          <p>Events are <strong>private by default</strong>: only you and the collaborators you invite can see them. You can choose to publish a read-only public page for an event. It shows only the measured positions, the fields you select and, if you choose, alerts; it is excluded from search engines. You can make the event private again at any time. The public demo uses simulated devices only.</p>
        </div>
      </Section>

      <Section id="retention" title="Retention, exports and automatic deletion">
        <div className="site-prose">
          <ul>
            <li><strong>During the event and its 48-hour analysis window</strong>, you can export everything: JSON Lines with the original payloads, CSV, Parquet, GeoJSON, PDF reports and a complete archive with checksums. Archives are available to download for 24 hours after they are built.</li>
            <li><strong>48 hours after the event ends</strong>, the event's environment is destroyed automatically: its database, worker, storage volume, network and credentials. You can also destroy it earlier. Download what you need before then: <strong>deleted research data cannot be recovered</strong>.</li>
            <li><strong>You receive a signed deletion receipt</strong> listing each removal that was verified. Deletion removes the data from the service; it is not a forensic wipe of the physical disk, and the hosting provider's own storage practices apply.</li>
            <li><strong>Backups</strong> cover only the platform's own database (accounts, event details, receipts), kept for 14 days. Research data is never backed up.</li>
          </ul>
        </div>
      </Section>

      <Section id="third" title="Service providers" band>
        <DataTable head={['Provider', 'Purpose', 'What it receives']} rows={[
          ['DigitalOcean', 'Hosting the server and DNS for the service', 'All data stored on the server, as its infrastructure provider'],
          ['Resend', 'Delivering sign-in codes and notification emails', 'Your email address and the email content (no research data)'],
          ['OpenFreeMap', 'Map backgrounds, loaded directly by your browser', 'Your IP address and which map tiles your browser requests'],
          ['Let’s Encrypt', 'TLS certificates for the service', 'No personal data'],
        ]} />
        <p className="small muted">If the operator enables optional satellite or terrain layers, those tiles are loaded by your browser from the configured provider in the same way. Links to GitHub and LinkedIn open those sites under their own privacy policies.</p>
      </Section>

      <Section id="browser" title="Cookies and browser storage">
        <div className="site-prose">
          <p>Conspectus uses one essential cookie: your session, set only after you sign in. It stores your theme preference in your browser, and the installable app caches its own interface files (never your data) so it can open offline. There are no advertising, analytics or tracking cookies, and fonts are served by Conspectus itself.</p>
        </div>
      </Section>

      <Section id="rights" title="Your choices" band>
        <div className="site-prose">
          <p>You can export or destroy your events at any time from the app. You can delete your account yourself from the Account page (select your email address at the top of the app); events you own must be cancelled or deleted first. Deleting the account removes your email address, sign-in sessions, invitations and templates. If you owned events, the account record is kept without your email address so their deletion receipts stay valid. To ask for a copy of your account information, use the <A to="/contact">contact options</A>.</p>
        </div>
      </Section>

      <Section id="changes" title="Changes to this notice">
        <p className="site-prose">If the way Conspectus handles data changes, this page will be updated and its date changed. Significant changes will be announced in the app.</p>
      </Section>
    </SitePage>
  );
}

/* ------------------------------------------------------------------ Terms */

export function TermsPage({ signedIn }: { signedIn?: boolean }) {
  return (
    <SitePage path="/terms" signedIn={signedIn} eyebrow="Legal" title="Terms of Service: free public beta"
      lede={<p>By using Conspectus you agree to these terms. Last updated {UPDATED}.</p>}>
      <Section id="service" title="1. The service">
        <p className="site-prose">Conspectus is a Cyclebyte project that provides temporary environments for collecting, viewing, analysing and exporting IoT telemetry during research events. It is offered free of charge as a public beta. Plans described as "coming soon" are not offers. The source code is licensed separately under the Apache License 2.0; these terms cover the hosted service.</p>
      </Section>

      <Section id="use" title="2. Acceptable use" band>
        <p className="site-prose">Use the service lawfully and for legitimate research, engineering, teaching or field work. Don't track people without the consent or legal authority you need, don't try to access other events, accounts or the infrastructure, don't get around limits or quotas, and don't rely on the service for safety-critical or emergency purposes. Keep your device tokens confidential. Limits for the beta are listed on the <A to="/pricing">pricing page</A> and may change.</p>
      </Section>

      <Section id="data" title="3. Your data and your responsibilities">
        <div className="site-prose">
          <p>You own your research data, and you are responsible for it: for having the right to collect it, for any approvals or consent your study needs, and for what you choose to publish. How data is handled is described in the <A to="/privacy">Privacy notice</A>.</p>
          <p><strong>Conspectus is not a backup or archive service.</strong> Each event, with all of its research data, is deleted automatically 48 hours after it ends, and deleted data cannot be recovered. Download what you need before then and keep your own copies.</p>
        </div>
      </Section>

      <Section id="availability" title="4. Availability, changes and suspension" band>
        <p className="site-prose">The beta has no availability commitment. It may be interrupted, changed, limited or ended at any time. Accounts or events that break these terms or put the service or other users at risk may be suspended or removed. You can stop using the service at any time.</p>
      </Section>

      <Section id="liability" title="5. No warranty and limitation of liability">
        <div className="site-prose">
          <p>The service is provided free, <strong>"as is" and "as available", without warranties of any kind</strong>, express or implied, including fitness for a particular purpose, accuracy of analytics, uninterrupted operation, or that data will not be lost.</p>
          <p>To the fullest extent permitted by law, Cyclebyte and the people behind Conspectus are <strong>not liable for any indirect, incidental, special or consequential damages, or for any loss of data, research, revenue or profits</strong>, arising from use of or inability to use the service, and their total liability for any claim is limited to zero, as the service is provided free of charge. You agree to indemnify them against claims arising from your data or your use of the service in breach of these terms.</p>
        </div>
      </Section>

      <Section id="changes" title="6. Changes" band>
        <p className="site-prose">These terms may be updated as the beta evolves; continuing to use the service means you accept the current version. Questions: see <A to="/contact">contact</A>.</p>
      </Section>
    </SitePage>
  );
}
