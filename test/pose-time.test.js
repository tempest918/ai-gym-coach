import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { friendlyPoseError, nextPoseTimestamp } from "../public/pose-time.js";

describe("pose timestamps", () => {
  it("keeps timestamps strictly increasing when video time jumps backward", () => {
    let last = -1;
    const seen = [];
    for (const now of [1000, 1033, 20, 20, 21, 8000]) {
      last = nextPoseTimestamp(last, now);
      seen.push(last);
    }
    for (let i = 1; i < seen.length; i += 1) {
      assert.ok(seen[i] > seen[i - 1], `${seen[i]} should be > ${seen[i - 1]}`);
    }
    assert.equal(seen[0], 1000);
    assert.equal(seen[2], 1034);
    assert.equal(seen[3], 1035);
  });

  it("turns a MediaPipe timestamp dump into a short message", () => {
    const raw =
      'INVALID_ARGUMENT: CalculatorGraph::Run() failed: Packet timestamp mismatch on a calculator receiving from stream "norm_rect". Current minimum expected timestamp is 8264012 but received 0.';
    const friendly = friendlyPoseError(new Error(raw));
    assert.equal(friendly, "Pose tracking lost sync. Scan the clip again.");
    assert.doesNotMatch(friendly, /INVALID_ARGUMENT|8264012|norm_rect/);
  });
});
