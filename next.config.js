/** @type {import('next').NextConfig} */

// The ABCA funnel's pages on americanbluecollaradvantage.com (and www):
// root = the quiz, plus the Privacy Policy and Terms the consent box links to.
const ABCA_HOSTS = ["americanbluecollaradvantage.com", "www.americanbluecollaradvantage.com"];
const ABCA_PAGES = [
  { source: "/", destination: "/abca-quiz.html" },
  // Landing page B of the Nov 2026 test: the instant form's questions.
  { source: "/qualify", destination: "/abca-quiz-if.html" },
  // Nov 24 2026 split test: the Nov 20 page with no knockouts, run in its own campaign.
  { source: "/open", destination: "/abca-quiz-open.html" },
  // Old ABCA campaign (Nov 29 2026): the Nov 20 no-knockout page; leads go to buyers only.
  { source: "/start", destination: "/abca-quiz-buyers.html" },
  { source: "/privacy", destination: "/abca-privacy.html" },
  { source: "/terms", destination: "/abca-terms.html" },
];

const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    // Host-scoped, so advertisely.io is unaffected — it keeps showing the app.
    // Only these exact paths are rewritten, so /api/* (the quiz's lead POST)
    // and everything else still work on the ABCA domain.
    return {
      beforeFiles: ABCA_HOSTS.flatMap((host) =>
        ABCA_PAGES.map((page) => ({ ...page, has: [{ type: "host", value: host }] })),
      ),
    };
  },
};

module.exports = nextConfig;
