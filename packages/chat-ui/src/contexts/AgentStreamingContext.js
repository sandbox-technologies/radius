import * as React from 'react';
const DEFAULT_VALUE = {
    isAwaitingAgentEvent: false,
    isStreaming: false,
    isCompacting: false,
    lastAgentRunKey: null,
};
export const AgentStreamingContext = React.createContext(DEFAULT_VALUE);
