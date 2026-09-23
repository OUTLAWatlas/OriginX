import { LegalPage, LegalSection } from "../components/landing/LegalPage";

export function Terms() {
  return (
    <LegalPage title="Terms and conditions" effectiveDate="[date to be set before publishing]">
      <LegalSection heading="Project status">
        <p>
          OriginX is an academic research and IP project. This site and the contributor portal are a working
          prototype, not a finished commercial product, and this is a draft terms document for the team to review
          and complete before any public or financial use.
        </p>
      </LegalSection>

      <LegalSection heading="What the protocol does">
        <p>
          OriginX values registered datasets using a committed-seed Shapley computation and settles disputes about
          that valuation through an on-chain bisection game, as described elsewhere on this site. Using the portal
          means interacting directly with smart contracts on the configured network; transactions are irreversible
          once confirmed.
        </p>
      </LegalSection>

      <LegalSection heading="No warranty">
        <p>
          The protocol, portal, and this site are provided as-is, without warranty of any kind. Smart contracts,
          the oracle, and the underlying model are experimental and have not been audited by a third party. Do not
          stake, register, or interact with real funds or sensitive data beyond what you can afford to lose or
          disclose.
        </p>
      </LegalSection>

      <LegalSection heading="Your responsibilities">
        <p>
          You are responsible for the data you register, including having the right to publish it (registered data
          becomes publicly retrievable via IPFS, see the privacy policy), for the security of your own wallet, and
          for any funds you stake or spend interacting with the protocol.
        </p>
      </LegalSection>

      <LegalSection heading="No investment advice">
        <p>
          Nothing on this site or in the portal is financial, investment, or legal advice. Any tokens used in the
          current deployment are for testing and demonstration.
        </p>
      </LegalSection>

      <LegalSection heading="Changes">
        <p>We may update these terms as the project develops. Continued use after a change constitutes acceptance of the update.</p>
      </LegalSection>

      <LegalSection heading="Contact">
        <p>Questions about these terms can be sent to [team contact email].</p>
      </LegalSection>
    </LegalPage>
  );
}
