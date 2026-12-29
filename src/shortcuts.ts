export interface ShortcutItem {
  keys: readonly string[];
  description: string;
}

export interface ShortcutGroup {
  id: 'list' | 'viewer' | 'common';
  title: string;
  items: readonly ShortcutItem[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'list',
    title: '목록',
    items: [
      { keys: ['↑', '↓'], description: '항목 사이로 포커스를 옮깁니다.' },
      { keys: ['Enter'], description: '선택한 폴더를 열거나 이미지를 내부 뷰어로 엽니다.' },
      { keys: ['→'], description: '선택한 폴더 안으로 들어갑니다.' },
      { keys: ['←'], description: '상위 폴더로 돌아갑니다.' },
    ],
  },
  {
    id: 'viewer',
    title: '내부 뷰어',
    items: [
      {
        keys: ['←', '→'],
        description: '한 장·두 장 보기에서 이전·다음 페이지로 이동합니다. 두 장 보기는 방향 설정에 따라 좌우가 바뀝니다.',
      },
      {
        keys: ['Home', 'End'],
        description: '현재 폴더의 첫 페이지와 마지막 페이지가 있는 곳으로 이동합니다.',
      },
      {
        keys: ['PageUp', 'PageDown'],
        description: '이전 폴더와 다음 폴더의 첫 페이지로 이동합니다.',
      },
      {
        keys: ['휠'],
        description: '한 장·두 장 보기에서 이전·다음 페이지로 넘기고, 세로 스크롤 보기에서는 연속으로 스크롤합니다.',
      },
      {
        keys: ['Ctrl+휠'],
        description: '한 장·두 장 보기에서 마우스가 가리키는 지점을 기준으로 50%~400%까지 확대·축소합니다.',
      },
      {
        keys: ['+', '-'],
        description: '한 장·두 장 보기에서 25%p씩 확대·축소합니다.',
      },
      {
        keys: ['0'],
        description: '한 장·두 장 보기의 확대를 화면 맞춤(100%)으로 되돌립니다.',
      },
      {
        keys: ['두 번 클릭'],
        description: '한 장·두 장 보기에서 맞춤과 직전 확대 비율(기본 200%)을 오갑니다.',
      },
      {
        keys: ['끌기'],
        description: '확대한 한 장·두 장 보기에서 화면을 끌어 이동합니다.',
      },
      {
        keys: ['R', 'Shift+R'],
        description: '현재 페이지를 시계 방향 / 반시계 방향으로 90°씩 회전합니다.',
      },
      { keys: ['G'], description: '쪽 번호 입력칸을 열어 원하는 페이지로 이동합니다.' },
      {
        keys: ['Esc'],
        description: '메뉴나 쪽 번호 입력칸을 닫고, 둘 다 없으면 내부 뷰어를 닫습니다.',
      },
      { keys: ['F11'], description: '내부 뷰어를 전체화면으로 켜고 끕니다.' },
      {
        keys: ['Alt+Enter'],
        description: '전체화면이 아닐 때 내부 뷰어 창을 최대화하거나 복원합니다.',
      },
    ],
  },
  {
    id: 'common',
    title: '창·공통',
    items: [
      {
        keys: ['Esc'],
        description:
          '열린 메뉴·대화상자·안내 패널을 닫고, 설정에서는 이전 화면으로 돌아가며 홈·목록에서는 작업 중이 아닐 때 앱을 닫습니다. 내부 뷰어에서는 뷰어를 닫습니다.',
      },
      {
        keys: ['Alt+Enter'],
        description: '내부 뷰어에서만 창을 최대화하거나 복원합니다.',
      },
      { keys: ['F11'], description: '내부 뷰어에서만 전체화면을 켜고 끕니다.' },
    ],
  },
];
