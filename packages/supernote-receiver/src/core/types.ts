/** Which agent harness is receiving a bridge event. */
export enum Harness {
  Amp = "amp",
  OpenCode = "opencode",
}

/** What a receiver did with one webhook delivery. */
export enum DeliveryOutcome {
  Rejected = "rejected",
  Duplicate = "duplicate",
  Handled = "handled",
}

/** The identifiers the bridge puts in a webhook body. */
export interface BridgeEvent {
  id: string;
  type: string;
  time: string;
  item: {
    id: string;
    kind: string;
    status: string;
  };
}

/** A Supernote request as the bridge API returns it. */
export interface BridgeRequest {
  id: string;
  device_path: string;
  opc_path: string;
  file_id: string;
  scope: "page" | "notebook" | "wiki";
  page: number;
  instruction: string;
  status: string;
}

/** A Supernote review as the bridge API returns it. */
export interface BridgeReview {
  id: string;
  title: string;
  file_path: string;
  file_id: string;
  version: number;
  origin: string;
  notes: string;
  status: string;
  decision_note?: string;
}
