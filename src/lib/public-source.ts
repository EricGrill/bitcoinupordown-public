import source from "../../public-source.json" with { type: "json" };

export type PublicSource = {
  repo: string;
  /** The public commit whose algorithm files match the ones running here. */
  commit: string | null;
  license: string;
};

/** Named in every daily file. The internal commit would mean nothing to a stranger. */
export const PUBLIC_SOURCE: PublicSource = {
  repo: source.repo,
  commit: source.commit,
  license: source.license,
};

/** The key that signs our Nostr posts. Pinned here, so the site cannot swap it without changing public code. */
export const SITE_PUBKEY = "24f3c7c172b51e76bf7b11f4d2ddb6d18d2a73ae7f43d44a0b24608ffd99046b";
