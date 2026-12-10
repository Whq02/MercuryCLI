import { Text } from '../../themedRenderer.js';
import { MessageResponse } from '../../tool-views/kit/MessageResponse.js';
export function RejectedToolUseMessage() {
  let t0;
      t0 = <MessageResponse height={1}><Text dimColor={true}>Tool use rejected</Text></MessageResponse>;
  return t0;
}
