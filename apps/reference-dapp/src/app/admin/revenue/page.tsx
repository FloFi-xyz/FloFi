// SPDX-License-Identifier: AGPL-3.0-only
import { Business, type Search } from '../../../components/admin/business';

export default function RevenuePage({ searchParams }: { searchParams: Search }) {
  return Business({ section: 'revenue', searchParams });
}
