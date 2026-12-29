-- Spec 0011, AC-27: a merge of two people who had a hand over offer between
-- them repoints both people columns of that offer to the kept person, so the
-- ended row reads "from the kept person to the kept person". The merge ends
-- a waiting offer first, so only a waiting offer to oneself is wrong. The
-- old check applied to every row and refused the whole merge.

alter table public.spot_handovers
  drop constraint spot_handovers_people_check;

alter table public.spot_handovers
  add constraint spot_handovers_people_check
  check (status <> 'waiting' or from_person_id <> to_person_id);
