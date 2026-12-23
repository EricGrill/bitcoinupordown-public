declare module "opentimestamps/index.js" {
  namespace OpenTimestamps {
    class Timestamp {
      msg: number[];
      allAttestations(): Map<number[], Notary.TimeAttestation>;
      isTimestampComplete(): boolean;
    }

    class DetachedTimestampFile {
      timestamp: Timestamp;
      fileDigest(): number[];
      serializeToBytes(): Uint8Array;
      static fromHash(fileHashOp: unknown, digest: number[]): DetachedTimestampFile;
      static fromBytes(fileHashOp: unknown, bytes: number[] | Uint8Array): DetachedTimestampFile;
      static deserialize(bytes: Uint8Array | number[]): DetachedTimestampFile;
    }

    namespace Ops {
      class OpSHA256 {}
    }

    namespace Notary {
      class TimeAttestation {}
      class PendingAttestation extends TimeAttestation {
        uri: string;
      }
      class BitcoinBlockHeaderAttestation extends TimeAttestation {
        height: number;
      }
    }

    interface StampOptions {
      calendars?: string[];
      m?: number;
    }

    function stamp(detached: DetachedTimestampFile, options?: StampOptions): Promise<void>;
    function upgrade(detached: DetachedTimestampFile, options?: StampOptions): Promise<boolean>;
    function info(detached: DetachedTimestampFile): string;
  }

  export = OpenTimestamps;
}
