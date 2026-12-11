import * as React from 'react';
import { ChatPathIcon } from '../../components/ChatPathIcon';
export function ReadToolPresentation({ active, title = active ? 'Reading' : 'Read', path, displayName = 'file', range, meta, shimmerStyle, className = 'flex min-w-0 items-center gap-1.5 text-xs text-(--browser-chrome-icon)', renderPath, }) {
    const fileIcon = path ? <ChatPathIcon path={path} className="size-3.5"/> : null;
    return (<div className={className}>
      {active ? (<span style={shimmerStyle} className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-(--chat-browser-accent)">{title}</span>
          <span className="flex min-w-0 items-center gap-0.5">
            {fileIcon}
            <span className="truncate text-(--browser-chrome-icon)">{displayName}</span>
          </span>
        </span>) : (<>
          <span className="shrink-0 text-(--browser-chrome-icon)">{title}</span>
          <span className="flex min-w-0 items-center gap-0.5">
            {fileIcon}
            {path && renderPath ? (renderPath(displayName, path)) : (<span className="truncate text-(--browser-chrome-icon)">{displayName}</span>)}
          </span>
        </>)}
      {range ? (<span className="shrink-0 text-(--browser-chrome-icon)">
          lines {range.startLine}-{range.endLine}
        </span>) : null}
      {meta && !active ? (<span className="shrink-0 text-(--browser-chrome-icon)">
          {meta.totalLines ? `${meta.totalLines} lines` : ''}
          {meta.exceededLimit ? ' (truncated)' : ''}
        </span>) : null}
    </div>);
}
