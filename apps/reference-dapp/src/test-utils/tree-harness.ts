// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Renders a component AND the function components inside it, each with its own hooks (`HookHarness`), into one plain element tree: what a screen would hold, without a DOM. For
 * components whose parts only make sense together. A type that is not a plain function (a lazy or forwarded one) stays as it is. The test mocks React's hooks with
 * `hook-harness.ts` hookMocks, as every component test here does; a component keeps its state while it stays at the same place under the same key.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from './hook-harness';

type Props = Readonly<Record<string, unknown>> & { readonly children?: ReactNode };
export type TreeNode = ReactElement<Props>;
export class TreeHarness {
  private readonly hosts = new Map<string, HookHarness>();
  private drawn: TreeNode[] = [];
  render(value: ReactNode): ReactNode { this.drawn = []; return this.expand(value, ''); }
  /** The props the last render gave to every use of a component (it is drawn into its parts, so it is no longer in the tree). */
  propsOf(component: unknown): readonly Props[] { return this.drawn.filter(node => node.type === component).map(node => node.props); }
  private expand(value: ReactNode, at: string): ReactNode {
    if (Array.isArray(value)) return value.map((item, i) => this.expand(item as ReactNode, `${at}/${isValidElement(item) && item.key !== null ? item.key : i}`));
    if (!isValidElement(value)) return value;
    const { type, props } = value as TreeNode;
    if (typeof type === 'function') {
      this.drawn.push(value as TreeNode);
      const path = `${at}/${type.name}`, host = this.hosts.get(path) ?? this.hosts.set(path, new HookHarness()).get(path)!;
      return this.expand(host.render(() => (type as (props: Props) => ReactNode)(props)), path);
    }
    return { ...value, props: { ...props, children: this.expand(props.children, `${at}/${typeof type === 'string' ? type : '*'}`) } } as TreeNode;
  }
  unmount() { for (const host of this.hosts.values()) host.unmount(); this.hosts.clear(); }
}
export function treeNodes(value: ReactNode): TreeNode[] {
  if (Array.isArray(value)) return value.flatMap(item => treeNodes(item as ReactNode));
  return isValidElement(value) ? [value as TreeNode, ...treeNodes((value as TreeNode).props.children)] : [];
}
export function treeText(value: ReactNode): string {
  if (Array.isArray(value)) return value.map(item => treeText(item as ReactNode)).join('');
  return isValidElement(value) ? treeText((value as TreeNode).props.children) : value === null || value === undefined || typeof value === 'boolean' ? '' : String(value);
}
