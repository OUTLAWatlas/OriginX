import { LegalPage, LegalSection } from "../components/landing/LegalPage";

export function Privacy() {
  return (
    <LegalPage title="Privacy policy" effectiveDate="[date to be set before publishing]">
      <LegalSection heading="What this covers">
        <p>
          This policy covers the OriginX contributor portal and this site. OriginX is a research project; this is a
          draft policy for the team to review and complete, not final legal text.
        </p>
      </LegalSection>

      <LegalSection heading="Data we collect">
        <p>
          <strong className="font-medium text-ink">Wallet address.</strong> Connecting a wallet shares your public
          address with the portal. Addresses are pseudonymous and are recorded on-chain regardless of this site,
          since they are part of any transaction you sign.
        </p>
        <p>
          <strong className="font-medium text-ink">Dataset content.</strong> A dataset you register is uploaded to
          the oracle backend, then published to IPFS and referenced on-chain by its content address (CID) and a
          content hash. This is the core mechanism the marketplace depends on, and it means a registered dataset is
          not private: it is publicly fetchable by anyone who has its CID, permanently. Do not register data you
          are not authorized to publish, or that identifies a person, without separately confirming you may do so.
        </p>
        <p>We do not currently collect names, email addresses, or payment information through this site.</p>
      </LegalSection>

      <LegalSection heading="How we use it">
        <p>
          Wallet addresses are used to attribute registrations, compute and pay out Shapley-derived rewards, and
          verify on-chain disputes. Dataset content is used to train and evaluate the round's model and is not used
          for any purpose beyond the protocol described on this site.
        </p>
      </LegalSection>

      <LegalSection heading="Retention and deletion">
        <p>
          Blockchain records and IPFS-published content are not designed to be deleted or edited. Once a dataset is
          registered, its hash and CID are permanent, and the underlying content will typically remain retrievable
          from IPFS indefinitely, even if the original publisher stops hosting it. Do not register anything you may
          later need to remove.
        </p>
      </LegalSection>

      <LegalSection heading="Third-party infrastructure">
        <p>
          The portal interacts with your self-hosted wallet (such as MetaMask), a public or private Ethereum-
          compatible blockchain, and the IPFS network. Each operates under its own terms and is outside our
          control.
        </p>
      </LegalSection>

      <LegalSection heading="Analytics and tracking">
        <p>This site does not currently run third-party analytics, advertising trackers, or cookies beyond what your browser requires to function.</p>
      </LegalSection>

      <LegalSection heading="Changes to this policy">
        <p>We may update this policy as the project develops. Material changes will update the effective date above.</p>
      </LegalSection>

      <LegalSection heading="Contact">
        <p>Questions about this policy can be sent to [team contact email].</p>
      </LegalSection>
    </LegalPage>
  );
}
