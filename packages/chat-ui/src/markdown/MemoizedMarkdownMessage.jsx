import * as React from 'react';
import { MarkdownBody } from './MarkdownMessage';
// Streamdown's default paragraph considers identical source positions equal,
// even when a correction replaced the text with a string of the same length.
const Paragraph = ({ node, children, ...props }) => {
    const child = node?.children.length === 1 ? node.children[0] : undefined;
    if (child?.type === 'element' && (child.tagName === 'img'
        || (child.tagName === 'code' && 'data-block' in child.properties)))
        return <>{children}</>;
    return <p {...props}>{children}</p>;
};
export const MemoizedMarkdownMessage = React.memo(function MemoizedMarkdownMessage({ id, visualizationSourceId, components, ...props }) {
    const overrides = React.useMemo(() => components?.p ? components : { ...components, p: Paragraph }, [components]);
    if (!props.text)
        return null;
    return <MarkdownBody {...props} components={overrides} visualizationSourceId={visualizationSourceId ?? id}/>;
});
