// SPDX-License-Identifier: AGPL-3.0-only
import { Business, type Search } from '../../../components/admin/business';

export default function UsersPage({ searchParams }: { searchParams: Search }) {
  return Business({ section: 'users', searchParams });
}
