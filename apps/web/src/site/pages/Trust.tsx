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
      <Note kind="warn" title="Draft pending owner review">This notice describes the implemented behaviour of the service. It has not yet been reviewed by a lawyer, and it makes no claim of compliance with any specific privacy law or regulation.</Note>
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
          ['Sign-in codes and sessions', 'To sign you in; only one-way hashes are stored', 'Codes expire after 10 minutes; sessions after 7 days or when you sign out'],
          ['Event details (name, description, schedule, map area, expected devices)', 'To schedule, provision and run your event and to show it in your dashboard', 'Kept with your account after the event is destroyed, as a record next to its deletion receipt'],
          ['Collaborator email addresses you invite', 'To send the invitation and grant access', 'While the membership or account exists'],
          ['Deletion receipts and an audit log of actions', 'Proof of deletion; security and accountability for changes to events and teams', 'While your account exists'],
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
          <p>You can export or destroy your events at any time from the app. To ask for a copy of your account information, or for your account to be deleted, use the <A to="/contact">contact options</A>; account deletion is handled by request during the beta, as there is no self-service option yet.</p>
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
      lede={<p>These terms govern use of the Conspectus free public beta. They are written to be read. Last updated {UPDATED}.</p>}>
      <Note kind="warn" title="Owner review required before public launch">
        <p>This is a draft prepared from how the service works. Items marked <span className="site-review">Owner review</span> need a decision by the owner and, ideally, a lawyer: the legal operator's identity, governing law and jurisdiction, limitation of liability, and age requirements. No legal compliance is claimed.</p>
      </Note>
      <Toc items={[['about', 'The service'], ['accounts', 'Accounts'], ['use', 'Acceptable use'], ['limits', 'Infrastructure limits'], ['availability', 'Availability'], ['responsibilities', 'Researcher responsibilities'], ['data', 'Retention and exports'], ['suspension', 'Suspension'], ['warranty', 'No warranty'], ['law', 'Legal'], ['changes', 'Changes']]} />

      <Section id="about" title="1. The service">
        <div className="site-prose">
          <p>Conspectus provides temporary, isolated environments for collecting, viewing, analysing and exporting telemetry from IoT devices during research events ("the service"). It is operated by Baseem as a Cyclebyte project <span className="site-review">Owner review: legal name and address of the operator</span>. The service is offered free of charge as a public beta. There are no paid plans today; plans described as "coming soon" are not offers.</p>
          <p>The source code is published separately under the Apache License 2.0. These terms cover use of the hosted service, not the code.</p>
        </div>
      </Section>

      <Section id="accounts" title="2. Accounts" band>
        <ul className="site-prose">
          <li>You need an email address you control. Anyone may register; access is not limited to academic addresses.</li>
          <li>You are responsible for activity under your account and for the collaborators you invite and the roles you give them.</li>
          <li>Keep device tokens confidential and revoke any you believe are exposed.</li>
          <li>You must be old enough to agree to these terms where you live. <span className="site-review">Owner review: minimum age</span></li>
        </ul>
      </Section>

      <Section id="use" title="3. Acceptable use">
        <p className="site-prose">Use the service for legitimate research, engineering, teaching and field operations. Do not:</p>
        <ul className="site-prose">
          <li>track people without their knowledge and the consent or legal authority your situation requires;</li>
          <li>collect data unlawfully, or use the service for surveillance, harassment, stalking or any activity that harms people;</li>
          <li>upload malware or content you have no right to process;</li>
          <li>attempt to access other events, accounts or the underlying infrastructure, or test the service's security outside the published reporting process;</li>
          <li>circumvent rate limits, quotas or capacity controls, or create accounts or reservations to hold capacity you don't use;</li>
          <li>use the service for safety-critical control, emergency response or any purpose where a delay or failure could cause injury or serious damage.</li>
        </ul>
      </Section>

      <Section id="limits" title="4. Infrastructure limits" band>
        <DataTable head={['Limit (free beta)', 'Value']} rows={[
          ['Devices per event', 'up to 100'],
          ['Reporting rate', 'one reading per device every 10 seconds, by measurement time'],
          ['Pre-event testing', 'up to 7 days'],
          ['Live operation', 'up to 3 days'],
          ['Post-event analysis', '48 hours, then automatic destruction'],
          ['Provisioned events per account', '1 at a time'],
          ['Storage per event', 'about 4 GiB'],
        ]} />
        <p className="small muted">Limits may change during the beta. Requests over a limit are refused with an explanation, and capacity may be unavailable for the dates you want; you will be offered alternatives or a waiting list.</p>
      </Section>

      <Section id="availability" title="5. Service availability">
        <div className="site-prose">
          <p>The beta runs on a single server with limited capacity. It is provided <strong>without any availability commitment or service level</strong>. It may be interrupted for maintenance, upgrades or incidents, and capacity may be paused for new registrations or events. Current status is on the <A to="/status">status page</A>. Plan your study so that a service interruption does not cause loss of irreplaceable data: keep a copy on your devices until they are acknowledged, and use buffering.</p>
          <p>The beta may be changed, limited or ended. If it ends, reasonable notice will be given so you can export your data.</p>
        </div>
      </Section>

      <Section id="responsibilities" title="6. Researcher responsibilities" band>
        <ul className="site-prose">
          <li>Obtaining any ethics approval, permits, consent and institutional sign-off your study needs, including for location data about people.</li>
          <li>Having the right to collect and process the data you send, and sending only what your study needs.</li>
          <li>Configuring your devices, firmware and schemas, and checking that your data is correct.</li>
          <li>Deciding whether to publish an event's public page, and what it shows.</li>
          <li>Complying with laws that apply to you, your institution and your study location.</li>
        </ul>
      </Section>

      <Section id="data" title="7. Data retention and export responsibilities">
        <div className="site-prose">
          <p>You own your research data; Conspectus processes it to provide the service, as described in the <A to="/privacy">Privacy notice</A>. <strong>Conspectus is not an archive or backup service.</strong> Each event's environment, with all of its research data, is destroyed automatically 48 hours after the event ends (or earlier if you destroy it). Deleted research data cannot be recovered, and it is never included in backups.</p>
          <p>It is your responsibility to download the exports and archive you need before destruction and to keep your own copies. Archives can be downloaded for 24 hours after they are built.</p>
        </div>
      </Section>

      <Section id="suspension" title="8. Suspension and termination" band>
        <p className="site-prose">Accounts or events that breach these terms, threaten the service or other researchers, or create legal risk may be suspended or removed, with notice where practical. You may stop using the service at any time and ask for your account to be deleted through the <A to="/contact">contact options</A>.</p>
      </Section>

      <Section id="warranty" title="9. No warranty">
        <p className="site-prose">The beta is provided "as is" and "as available", without warranties of any kind, including fitness for a particular purpose, accuracy of analytics, or uninterrupted operation, to the extent permitted by law. <span className="site-review">Owner review: limitation of liability wording</span></p>
      </Section>

      <Section id="law" title="10. Governing law" band>
        <p className="site-prose">These terms are governed by the laws of a jurisdiction to be confirmed. <span className="site-review">Owner review: governing law, venue, and consumer protections that cannot be waived</span></p>
      </Section>

      <Section id="changes" title="11. Changes">
        <p className="site-prose">These terms may be updated as the beta evolves. Material changes will be shown in the app before they take effect; continuing to use the service after that means you accept them. Questions: see <A to="/contact">contact</A>.</p>
      </Section>
    </SitePage>
  );
}
