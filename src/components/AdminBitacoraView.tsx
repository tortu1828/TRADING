import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  Layers,
  Calendar,
  DollarSign,
  TrendingUp,
  Users,
  User,
  Search,
  CheckCircle2,
  AlertCircle,
  Clock,
  FileSpreadsheet,
  ChevronDown,
  ChevronUp,
  Eye,
  Play,
  ArrowRight,
  Bell,
  Send,
  Plus,
  Sparkles,
  RefreshCw,
  SlidersHorizontal,
  Lock,
  Unlock,
  Check,
  ShieldCheck,
  Info,
  Maximize2,
  Minimize2,
  Trash2,
  Edit,
  FolderOpen,
} from 'lucide-react';
import { BitacoraCategory, CategoryGroupInfo, DailyGroupOperation, MonthlyCycle, UserProfile, CycleUserResult, CapitalAdjustment } from '../types';
import { dataStore } from '../lib/dataStore';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  formatCOP,
  formatUSD,
  formatTRM,
  calculateUserMonthlyResult,
  getCategoryForCapital,
} from '../lib/financialEngine';
import { DailyOperationsModal } from './DailyOperationsModal';
import { ExcelBitacoraImportModal } from './ExcelBitacoraImportModal';
import { EditTRMModal } from './EditTRMModal';
import { useAuth } from '../context/AuthContext';
import { firestoreService } from '../lib/firestoreService';

interface AdminBitacoraViewProps {
  onNavigate?: (tab: string) => void;
}

const OperationalBitacoraView: React.FC<AdminBitacoraViewProps & { currentCycle: MonthlyCycle; viewMode?: 'operational' | 'historical' | 'preview' }> = ({ onNavigate, currentCycle, viewMode = 'operational' }) => {
  const { currentUser, isSuperAdmin } = useAuth();
  const [selectedCategory, setSelectedCategory] = useState<BitacoraCategory | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedGroupForDailyOps, setSelectedGroupForDailyOps] = useState<CategoryGroupInfo | null>(null);
  const [showExcelModal, setShowExcelModal] = useState<boolean>(false);
  const [showTrmModal, setShowTrmModal] = useState<boolean>(false);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Record<string, boolean>>({});
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [notifyingKey, setNotifyingKey] = useState<string | null>(null);
  const [tradeToVoid, setTradeToVoid] = useState<DailyGroupOperation | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voidLoading, setVoidLoading] = useState(false);
  const voidInFlight = useRef(false);


  // Modal para aperturar un nuevo grupo de capital manual
  const [showNewGroupModal, setShowNewGroupModal] = useState<boolean>(false);
  const [newGroupCapitalCop, setNewGroupCapitalCop] = useState<string>('');
  const [newGroupInitialUsd, setNewGroupInitialUsd] = useState<string>('');
  const [newGroupDate, setNewGroupDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [newGroupNotes, setNewGroupNotes] = useState<string>('');

  // Modal para Cierre Operativo Global y Notificaciones
  const [showGlobalClosureModal, setShowGlobalClosureModal] = useState<boolean>(false);
  const [shouldNotifyOnGlobalClose, setShouldNotifyOnGlobalClose] = useState<boolean>(true);

  // Modal para Purga de Datos de Prueba (SuperAdmin)
  const [showPurgeModal, setShowPurgeModal] = useState<boolean>(false);
  const [isPurging, setIsPurging] = useState<boolean>(false);
  const [dryRunLoading, setDryRunLoading] = useState<boolean>(false);
  const [dryRunResult, setDryRunResult] = useState<any>(null);
  const [purgeConfirmationInput, setPurgeConfirmationInput] = useState<string>('');
  const [purgeError, setPurgeError] = useState<string | null>(null);

  const isClosed = currentCycle.status === 'CLOSED';
  const config = dataStore.getConfig();

  const marketTrmCandidate =
    Number(config.trmMarketRate);

  const marketSource =
    String(config.trmSource || '')
      .trim()
      .toLowerCase();

  const hasAuthoritativeMarketTrm =
    Number.isFinite(marketTrmCandidate) &&
    marketTrmCandidate > 1000 &&
    marketTrmCandidate < 10000 &&
    (
      marketSource === 'dolar-colombia.com' ||
      marketSource === 'dolar_colombia'
    );

  const closedCycleTrmCandidate =
    Number(currentCycle.closingTrm ?? currentCycle.trmApplied);

  const trm = isClosed
    ? (Number.isFinite(closedCycleTrmCandidate) && closedCycleTrmCandidate > 0 ? closedCycleTrmCandidate : 0)
    : hasAuthoritativeMarketTrm ? marketTrmCandidate : 0;

  // Cada operaci?n diaria conserva la TRM con la que
  // fue procesada por el backend.
  const resolveOperationGrossCop = (
    op: {
      amountUsd?: number;
      grossCop?: number;
      trmUsed?: number;
    }
  ): number => {
    const persistedGross =
      Number(op.grossCop);

    if (Number.isFinite(persistedGross)) {
      return persistedGross;
    }

    const persistedTrm =
      Number(op.trmUsed);

    if (
      Number.isFinite(persistedTrm) &&
      persistedTrm > 0
    ) {
      return (
        Number(op.amountUsd || 0) *
        persistedTrm
      );
    }

    // Fail-closed:
    // jam?s reconstruir con una TRM inventada.
    return 0;
  };
  const hasOperationalCycle = viewMode === 'operational' && isOperationalBitacoraCycle(currentCycle, config.operationalCycleId);
  const canVoidTrades = hasOperationalCycle && isSuperAdmin && currentCycle.status === 'OPEN' &&
    currentCycle.operationalStatus === 'STARTED' && config.operationalCycleId === currentCycle.cycleId &&
    !currentCycle.isClosing && !currentCycle.isStarting && !currentCycle.closedAt &&
    !(Number(currentCycle.closureVersion || 0) > 0);

  const openVoidTrade = (op: DailyGroupOperation) => {
    if (!canVoidTrades || voidInFlight.current) return;
    setVoidReason('');
    setVoidError(null);
    setTradeToVoid(op);
  };
  const confirmVoidTrade = async () => {
    if (!tradeToVoid || voidInFlight.current) return;
    if (!canVoidTrades || tradeToVoid.cycleId !== currentCycle.cycleId) {
      setVoidError('El ciclo ya no está habilitado para anulaciones.');
      return;
    }
    if (voidReason.trim().length < 3) {
      setVoidError('Indica el motivo de la anulación (mínimo 3 caracteres).');
      return;
    }
    voidInFlight.current = true;
    setVoidLoading(true);
    setVoidError(null);
    setErrorToast(null);
    setSuccessToast(null);
    try {
      const response = await dataStore.voidDailyOperationAsync(tradeToVoid.id, tradeToVoid.cycleId, voidReason.trim());
      setTradeToVoid(null);
      setSuccessToast(response.message);
      setTimeout(() => setSuccessToast(null), 6500);
    } catch (err: any) {
      setVoidError(err?.message || 'No se confirmó la anulación. Revisa el estado del trade antes de reintentar.');
    } finally {
      voidInFlight.current = false;
      setVoidLoading(false);
    }
  };


  // Get categorized groups
  const originalGroups = dataStore.getCategoryGroups(currentCycle.cycleId);
  const groupsByCategory = buildClassicGroups(originalGroups, dataStore.getDailyOperations(currentCycle.cycleId), viewMode === 'preview' ? dataStore.getActiveUsers() : undefined);
  const blueGroups = groupsByCategory.AZUL || [];
  const greenGroups = groupsByCategory.VERDE || [];
  const blackGroups = groupsByCategory.NEGRA || [];

  const allGroups: CategoryGroupInfo[] = [...blueGroups, ...greenGroups, ...blackGroups];
  // Operaciones pendientes del ciclo completo.
  // IMPORTANTE: no se filtran por los grupos vigentes porque un usuario puede
  // cambiar de capital dentro del mismo ciclo. Los trades anteriores deben
  // seguir contando y cerrándose con sus destinatarios históricos.
  const allActiveOps = dataStore
    .getDailyOperations(currentCycle.cycleId)
    .filter((op) => !(op as any).globalClosedAt);

  const activeFinancialUsers = dataStore.getActiveUsers();

  // RESULTADOS AUTORITATIVOS DEL CICLO POR USUARIO.
  // Estos acumulados sobreviven a un cambio de capital dentro del mismo ciclo
  // y son la fuente correcta para la fila financiera del inversionista.
  const cycleUserResults =
    dataStore.getUserResults(currentCycle.cycleId).filter(r => !isClosed || r.isCycleClosed === true);

  const globalActiveUsdTotal =
    allActiveOps.reduce(
      (sum, op) =>
        sum +
        Number(op.amountUsd || 0),
      0
    );

  const operatedGroupsList =
    allGroups
      .map((group) => {

        const ops =
          dataStore
            .getDailyOperations(
              currentCycle.cycleId,
              group.category,
              group.groupCapitalCop
            )
            .filter(
              (op) =>
                !(op as any)
                  .globalClosedAt
            );

        if (ops.length === 0) {
          return null;
        }

        return {
          ...group,

          usdOperated:
            ops.reduce(
              (sum, op) =>
                sum +
                Number(
                  op.amountUsd ||
                  0
                ),
              0
            ),

          groupGrossCop:
            ops.reduce(
              (sum, op) =>
                sum +
                resolveOperationGrossCop(op),
              0
            ),

          activeOpsCount:
            ops.length,
        };
      })
      .filter(
        (group):
          group is NonNullable<
            typeof group
          > =>
            group !== null
      );

  const operatedUsersMap =
    new Map<string, {
      user: UserProfile;
      category: BitacoraCategory;
      groupCapitalCop: number;
      usdOperatedGroup: number;
      userPercentage: number;
      userProfitCop: number;
      userProfitUsd: number;
      grossCopIndividual: number;
      adminCommissionCop: number;
    }>();

  if (hasOperationalCycle) allActiveOps.forEach((op) => {
    // authorizedUids de cada trade es la autoridad histórica.
    // Resolver contra todos los participantes activos evita perder un trade
    // anterior cuando el inversionista ya cambió de grupo/capital.
    const recipients =
      dataStore.resolveOperationRecipients(
        op,
        activeFinancialUsers
      );

    recipients.forEach((user) => {

      if (
        user.role === 'ADMIN' ||
        user.userCode?.startsWith(
          'ADM'
        )
      ) {
        return;
      }

      const rawUserPct =
        user.userPercentage ??
        75;

      const rawAdminPct =
        user.adminPercentage ??
        25;

      const userPct =
        rawUserPct <= 1
          ? rawUserPct * 100
          : rawUserPct;

      const adminPct =
        rawAdminPct <= 1
          ? rawAdminPct * 100
          : rawAdminPct;

      const opUsd =
        Number(
          op.amountUsd || 0
        );

      const persistedGrossCop =
        resolveOperationGrossCop(op);

      const opTrm =
        opUsd !== 0
          ? persistedGrossCop / opUsd
          : 0;

      const calc =
        calculateUserMonthlyResult(
          opUsd,
          opTrm,
          userPct,
          adminPct
        );

      const uid =
        String(
          user.uid ||
          user.id ||
          user.userCode
        );

      const rowKey =
        `${uid}_${op.category}_${op.groupCapitalCop}`;

      const current =
        operatedUsersMap.get(
          rowKey
        );

      if (current) {

        current.usdOperatedGroup +=
          opUsd;

        current.userProfitCop +=
          calc.userProfitCop;

        current.userProfitUsd +=
          calc.userProfitUsd;

        current.grossCopIndividual +=
          calc.grossCop;

        current.adminCommissionCop +=
          calc.adminCommissionCop;

        return;
      }

      operatedUsersMap.set(
        rowKey,
        {
          user,

          category:
            op.category,

          groupCapitalCop:
            Number(
              op.groupCapitalCop
            ),

          usdOperatedGroup:
            opUsd,

          userPercentage:
            userPct,

          userProfitCop:
            calc.userProfitCop,

          userProfitUsd:
            calc.userProfitUsd,

          grossCopIndividual:
            calc.grossCop,

          adminCommissionCop:
            calc.adminCommissionCop,
        }
      );
    });
  });

  // BITACORA_OPERATED_USERS_CAPITAL_ASC
  const operatedUsersList =
    Array.from(
      operatedUsersMap.values()
    ).sort((a, b) => {
      const capitalDifference =
        Number(a.groupCapitalCop || 0) -
        Number(b.groupCapitalCop || 0);

      if (capitalDifference !== 0) {
        return capitalDifference;
      }

      return String(
        a.user.userCode || ''
      ).localeCompare(
        String(b.user.userCode || '')
      );
    });

  const globalActiveGrossCopTotal =
    operatedUsersList.reduce(
      (sum, item) =>
        sum +
        item.grossCopIndividual,
      0
    );

  const totalClientProfitCopGlobal =
    operatedUsersList.reduce(
      (sum, item) =>
        sum +
        item.userProfitCop,
      0
    );

  const totalAdminCommissionCopGlobal =
    operatedUsersList.reduce(
      (sum, item) =>
        sum +
        item.adminCommissionCop,
      0
    );


  const cycleOperations = dataStore.getDailyOperations(currentCycle.cycleId);
  const totalOperationsCount = cycleOperations.length;
  const totalUsdAcrossGroups = cycleOperations.reduce((sum, op) => sum + Number(op.amountUsd || 0), 0);
  const totalInvestorsInGroups = allGroups.reduce((acc, g) => acc + g.users.length, 0);
  const totalGrossCopGenerated = cycleUserResults.reduce((sum, result) => sum + Number(result.totalGrossCop || 0), 0);
  const officialUserProfit = cycleUserResults.reduce((sum, result) => sum + Number(result.userProfitCop || 0), 0);
  const officialAdminCommission = cycleUserResults.reduce((sum, result) => sum + Number(result.adminCommissionCop || 0), 0);
  const officialSummary = isClosed ? dataStore.getFinancialSummaries().find(r => r.cycleId === currentCycle.cycleId) : undefined;

  const closedGroupBreakdown = isClosed ? reconcileClosedTradeGroups(currentCycle, cycleOperations, cycleUserResults, dataStore.getUsers(), officialSummary) : undefined;

  // Handlers para purga de datos de prueba (SuperAdmin)
  const handleOpenPurgeModal = async () => {
    if (!hasOperationalCycle) return;
    setShowPurgeModal(true);
    setDryRunLoading(true);
    setPurgeError(null);
    setPurgeConfirmationInput('');
    setDryRunResult(null);
    try {
      const res = await firestoreService.adminPurgeTradingTestDataCallable({
        dryRun: true,
        confirmation: '',
        cycleId: currentCycle.cycleId,
      });
      setDryRunResult(res);
    } catch (err: any) {
      setPurgeError(err.message || 'Error al ejecutar auditoría previa de purga.');
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleExecutePurge = async () => {
    if (!hasOperationalCycle) return;
    if (purgeConfirmationInput !== 'LIMPIAR BITÁCORAS DE PRUEBA') {
      setPurgeError('Debes escribir exactamente la frase de confirmación.');
      return;
    }
    setIsPurging(true);
    setPurgeError(null);
    try {
      const res = await firestoreService.adminPurgeTradingTestDataCallable({
        dryRun: false,
        confirmation: 'LIMPIAR BITÁCORAS DE PRUEBA',
        cycleId: currentCycle.cycleId,
      });
      dataStore.purgeTradingTestDataLocal(currentCycle.cycleId);
      setShowPurgeModal(false);
      setSuccessToast(`✓ ${res.message || 'Limpieza de bitácoras de prueba completada con éxito.'}`);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setPurgeError(err.message || 'Error al ejecutar la purga.');
    } finally {
      setIsPurging(false);
    }
  };

  // Totales por categoría
  const blueTotalCap = blueGroups.reduce((sum, g) => sum + g.groupCapitalCop * g.users.length, 0);
  const greenTotalCap = greenGroups.reduce((sum, g) => sum + g.groupCapitalCop * g.users.length, 0);
  const blackTotalCap = blackGroups.reduce((sum, g) => sum + g.groupCapitalCop * g.users.length, 0);

  const blueUsersCount = blueGroups.reduce((sum, g) => sum + g.users.length, 0);
  const greenUsersCount = greenGroups.reduce((sum, g) => sum + g.users.length, 0);
  const blackUsersCount = blackGroups.reduce((sum, g) => sum + g.users.length, 0);

  const toggleGroupExpand = (key: string) => {
    setExpandedGroupKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleExpandAll = (expand: boolean) => {
    const newKeys: Record<string, boolean> = {};
    displayedGroups.forEach((g) => {
      newKeys[`${g.category}_${g.groupCapitalCop}`] = expand;
    });
    setExpandedGroupKeys(newKeys);
  };

  const handleNotifyGroup = (group: CategoryGroupInfo) => {
    if (!hasOperationalCycle) {
      setErrorToast('No hay un ciclo operativo iniciado en este momento.');
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }
    const groupKey = `${group.category}_${group.groupCapitalCop}`;
    setErrorToast(null);
    setSuccessToast(null);

    const activeOperations = dataStore
      .getDailyOperations(currentCycle.cycleId, group.category, group.groupCapitalCop)
      .filter((op) => op.status !== 'CONSOLIDATED');

    if (activeOperations.length === 0) {
      setErrorToast(`El grupo ${formatCOP(group.groupCapitalCop)} no tiene operaciones activas pendientes por notificar.`);
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }

    try {
      setNotifyingKey(groupKey);
      let totalSentCount = 0;
      activeOperations.forEach((op) => {
        const res = dataStore.sendDailyGroupNotification(
          currentCycle.cycleId,
          group.category,
          group.groupCapitalCop,
          op.amountUsd,
          op.date || new Date().toISOString().split('T')[0],
          op.notes || 'Operación registrada en la bitácora diaria',
          currentUser?.id || 'admin_root_uid',
          currentUser?.fullName || 'Administrador Principal',
          op.id,
          op
        );
        totalSentCount += res.sentCount;
      });
      setSuccessToast(`✓ Se enviaron ${totalSentCount} notificaciones individuales a los inversionistas del grupo.`);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setErrorToast(err.message || 'Error al enviar notificaciones.');
      setTimeout(() => setErrorToast(null), 4000);
    } finally {
      setNotifyingKey(null);
    }
  };

  const handleNotifyAllGlobal = () => {
    if (!hasOperationalCycle) return;
    setErrorToast(null);
    setSuccessToast(null);

    if (operatedUsersList.length === 0 || allActiveOps.length === 0) {
      setErrorToast('No hay operaciones activas ni inversionistas pendientes por notificar.');
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }

    try {
      const res = dataStore.notifyAllActiveDailyOperations(
        currentCycle.cycleId,
        currentUser?.id || 'admin_root_uid',
        currentUser?.fullName || 'Administrador Principal'
      );
      setSuccessToast(res.message);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setErrorToast(err.message || 'Error al enviar notificaciones.');
      setTimeout(() => setErrorToast(null), 4000);
    }
  };

  const handleExecuteConsolidateAllGlobal = async () => {
    if (!hasOperationalCycle) return;
    setErrorToast(null);
    setSuccessToast(null);

    if (allActiveOps.length === 0) {
      setErrorToast('No hay operaciones activas pendientes por cerrar en ninguna bitácora.');
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }

    try {
      const res = await dataStore.consolidateAllDailyOperations(
        currentCycle.cycleId,
        shouldNotifyOnGlobalClose,
        currentUser?.id || 'admin_root_uid',
        currentUser?.fullName || 'Administrador Principal'
      );
      setSuccessToast(res.message);
      setShowGlobalClosureModal(false);
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setErrorToast(err.message || 'Error al consolidar todas las operaciones diarias.');
      setTimeout(() => setErrorToast(null), 4000);
    }
  };

  const handleConsolidateAllGlobal = () => {
    if (!hasOperationalCycle) return;
    if (allActiveOps.length === 0) {
      setErrorToast('No hay operaciones activas pendientes por cerrar en ninguna bitácora.');
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }
    setShowGlobalClosureModal(true);
  };

  const handleCreateManualGroupOperation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasOperationalCycle) {
      setErrorToast('No hay un ciclo operativo iniciado en este momento.');
      setTimeout(() => setErrorToast(null), 4000);
      return;
    }
    const capital = parseFloat(newGroupCapitalCop.replace(/[^0-9]/g, ''));
    const usd = parseFloat(newGroupInitialUsd.replace(/[^0-9.]/g, ''));

    if (isNaN(capital) || capital < 2_000_000) {
      setErrorToast('Ingresa un valor de capital válido (mínimo $2.000.000 COP).');
      return;
    }

    if (isNaN(usd) || usd <= 0) {
      setErrorToast('Ingresa un monto operado en USD válido mayor a cero.');
      return;
    }

    const category = getCategoryForCapital(capital);

    try {
      const res = dataStore.addDailyOperation(
        currentCycle.cycleId,
        category,
        capital,
        newGroupDate || new Date().toISOString().split('T')[0],
        usd,
        newGroupNotes || `Apertura y registro directo para grupo ${formatCOP(capital)}`,
        currentUser?.id || 'admin_root_uid',
        currentUser?.fullName || 'Administrador Principal'
      );

      setSuccessToast(`✓ ${res.message}`);
      setShowNewGroupModal(false);
      setNewGroupCapitalCop('');
      setNewGroupInitialUsd('');
      setNewGroupNotes('');
      setExpandedGroupKeys((prev) => ({
        ...prev,
        [`${category}_${capital}`]: true,
      }));
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: any) {
      setErrorToast(err.message || 'Error al crear la operación del grupo.');
      setTimeout(() => setErrorToast(null), 4000);
    }
  };

  const categories = [
    {
      key: 'ALL' as const,
      label: 'Todas las Bitácoras',
      badgeLabel: 'General',
      rangeText: 'Todos los Rangos',
      icon: Layers,
      count: allGroups.length,
      usersCount: totalInvestorsInGroups,
      totalCap: blueTotalCap + greenTotalCap + blackTotalCap,
      color: 'text-slate-300',
      activeBg: 'bg-slate-800 text-slate-100 border-slate-600 shadow-slate-900/60 ring-1 ring-slate-600',
    },
    {
      key: 'AZUL' as const,
      label: 'Bitácora Azul',
      badgeLabel: 'Azul',
      rangeText: '$2M - $9.999.999 COP',
      icon: Activity,
      count: blueGroups.length,
      usersCount: blueUsersCount,
      totalCap: blueTotalCap,
      color: 'text-blue-400',
      activeBg: 'bg-blue-950 text-blue-100 border-blue-500 shadow-blue-950/60 ring-1 ring-blue-500',
    },
    {
      key: 'VERDE' as const,
      label: 'Bitácora Verde',
      badgeLabel: 'Verde',
      rangeText: '$10M - $59.999.999 COP',
      icon: Activity,
      count: greenGroups.length,
      usersCount: greenUsersCount,
      totalCap: greenTotalCap,
      color: 'text-emerald-400',
      activeBg: 'bg-emerald-950 text-emerald-100 border-emerald-500 shadow-emerald-950/60 ring-1 ring-emerald-500',
    },
    {
      key: 'NEGRA' as const,
      label: 'Bitácora Negra',
      badgeLabel: 'Negra',
      rangeText: '$60M+ COP',
      icon: Activity,
      count: blackGroups.length,
      usersCount: blackUsersCount,
      totalCap: blackTotalCap,
      color: 'text-zinc-300',
      activeBg: 'bg-zinc-900 text-zinc-100 border-zinc-700 shadow-zinc-950/60 ring-1 ring-zinc-700',
    },
  ];

  const displayedGroups = allGroups.filter((g) => {
    if (selectedCategory !== 'ALL' && g.category !== selectedCategory) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const matchesCapital =
      formatCOP(g.groupCapitalCop).toLowerCase().includes(q) || g.groupCapitalCop.toString().includes(q);
    const matchesCategory = g.category.toLowerCase().includes(q);
    const matchesUser = g.users.some(
      (u) =>
        String(u.fullName || '').toLowerCase().includes(q) ||
        String(u.userCode || '').toLowerCase().includes(q) ||
        (u.documentId && u.documentId.toLowerCase().includes(q))
    );
    return matchesCapital || matchesCategory || matchesUser;
  });

  const allDisplayedExpanded = displayedGroups.length > 0 && displayedGroups.every(
    (g) => !!expandedGroupKeys[`${g.category}_${g.groupCapitalCop}`]
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Toast notifications */}
      {successToast && (
        <div className="fixed top-20 right-6 z-50 p-4 rounded-xl bg-emerald-950 border border-emerald-500/50 text-emerald-200 text-xs flex items-center gap-3 shadow-2xl shadow-emerald-950/60 animate-in slide-in-from-top-2">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="font-semibold">{successToast}</span>
        </div>
      )}

      {errorToast && (
        <div className="fixed top-20 right-6 z-50 p-4 rounded-xl bg-red-950 border border-red-500/50 text-red-200 text-xs flex items-center gap-3 shadow-2xl shadow-red-950/60 animate-in slide-in-from-top-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span className="font-semibold">{errorToast}</span>
        </div>
      )}

      {!hasOperationalCycle && (
        <div className="p-4 bg-amber-900/40 border border-amber-500/30 rounded-2xl flex items-center gap-3 text-amber-200 animate-in fade-in slide-in-from-top-2">
          <AlertCircle className="w-5 h-5 shrink-0 text-amber-400 animate-pulse" />
          <div className="text-xs sm:text-sm font-medium">
            {viewMode === 'historical' ? 'Ciclo cerrado: consulta histórica de solo lectura.' : 'Sin ciclo operativo iniciado. Se muestran los capitales vigentes de los perfiles y los resultados del último cierre como referencia.'} Registro, importación, consolidación y anulación bloqueados.
          </div>
        </div>
      )}

      {/* Main Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-900/90 to-blue-950/40 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400 shadow-md shadow-blue-500/10">
                <SlidersHorizontal className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-100 flex items-center gap-2">
                  Bitácoras de Trading Diarias
                  <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-blue-500/20 border border-blue-500/40 text-blue-300 font-bold uppercase">
                    {hasOperationalCycle ? 'Tiempo Real' : viewMode === 'preview' ? 'Vista previa' : 'Solo lectura'}
                  </span>
                </h1>
                <p className="text-xs text-slate-400">
                  {viewMode === 'operational' ? 'Ciclo operativo:' : 'Resultados del ciclo:'}{' '}
                  <span className="font-bold text-slate-200">{currentCycle.name}</span> • TRM Oficial:{' '}
                  <span className="font-mono font-bold text-emerald-400">{trm > 0 ? `${formatTRM(trm)} COP` : 'No disponible'}</span>
                </p>
              </div>
            </div>
            <p className="text-xs text-slate-400 max-w-3xl leading-relaxed pt-1">
              {hasOperationalCycle ? 'Organización ordenada de grupos de capital exacto. Despliega cualquier grupo (individual o multicuenta) para registrar los trades diarios en USD, consultar los beneficiarios y sincronizar automáticamente el Cierre Mensual.' : viewMode === 'preview' ? 'Capitales vigentes de los perfiles; ganancias, comisiones y TRADES del último ciclo cerrado. Los grupos anteriores conservan sus operaciones. No son capitales de apertura confirmados.' : 'Consulta las liquidaciones definitivas y los TRADES del grupo original, incluyendo operaciones anteriores a un ajuste de capital.'}
            </p>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {!hasOperationalCycle && viewMode === 'preview' && <button type="button" disabled className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold opacity-40 cursor-not-allowed"><Plus className="inline w-4 h-4" /> Nuevo Trade / Grupo</button>}
            {hasOperationalCycle && <>
            <button
              type="button"
              onClick={handleConsolidateAllGlobal}
              disabled={!hasOperationalCycle || allActiveOps.length === 0}
              className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-md shadow-emerald-600/20"
              title={!hasOperationalCycle ? "No hay un ciclo operativo iniciado" : `Cerrar la jornada diaria activa en todas las bitácoras (${formatUSD(globalActiveUsdTotal)}) y consolidar las ganancias en el Cierre Mensual`}
            >
              <Lock className="w-4 h-4" />
              <span>Cerrar Jornada Global ({formatUSD(globalActiveUsdTotal)})</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!hasOperationalCycle) {
                  setErrorToast('No hay un ciclo operativo iniciado en este momento.');
                  setTimeout(() => setErrorToast(null), 4000);
                  return;
                }
                if (operatedUsersList.length === 0 || allActiveOps.length === 0) {
                  setErrorToast('No hay operaciones activas ni inversionistas pendientes por notificar.');
                  setTimeout(() => setErrorToast(null), 4000);
                  return;
                }
                setShowGlobalClosureModal(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-md shadow-indigo-600/20"
              title="Enviar notificaciones personalizadas con nombre y ganancia a todos los usuarios operados"
            >
              <Send className="w-4 h-4 text-indigo-200" />
              <span>Notificar a Todos ({operatedUsersList.length})</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!hasOperationalCycle) {
                  setErrorToast('No hay un ciclo operativo iniciado en este momento.');
                  setTimeout(() => setErrorToast(null), 4000);
                  return;
                }
                setShowNewGroupModal(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-md shadow-blue-600/20"
              title="Aperturar un nuevo grupo o registrar un trade directo"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo Trade / Grupo</span>
            </button>

            <button
              onClick={() => {
                if (!hasOperationalCycle) {
                  setErrorToast('No hay un ciclo operativo iniciado en este momento.');
                  setTimeout(() => setErrorToast(null), 4000);
                  return;
                }
                setShowExcelModal(true);
              }}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-sm"
              title="Importar operaciones desde archivo Excel"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              <span>Importar Excel</span>
            </button>

            <button
              onClick={() => setShowTrmModal(true)}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-sm"
              title="Ajustar Tasa Representativa del Mercado"
            >
              <DollarSign className="w-4 h-4 text-amber-400" />
              <span>Ajustar TRM</span>
            </button>

            {isSuperAdmin && (
              <button
                type="button"
                onClick={handleOpenPurgeModal}
                className="px-3.5 py-2 rounded-xl bg-rose-950/70 hover:bg-rose-900/80 text-rose-200 border border-rose-800/80 text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-sm"
                title="Limpiar datos de prueba del ciclo activo (trades, cálculos y notificaciones)"
              >
                <Trash2 className="w-4 h-4 text-rose-400" />
                <span>Limpiar datos de prueba</span>
              </button>
            )}

            </>}
            {onNavigate && viewMode !== 'historical' && (
              <button
                onClick={() => onNavigate('monthly_closure')}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 text-xs font-extrabold flex items-center gap-2 transition cursor-pointer shadow-lg shadow-amber-500/20"
              >
                <span>Ir al Cierre Mensual</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Global summary stats cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-5 mt-5 border-t border-slate-800/80 font-mono text-xs">
          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80">
            <span className="text-[10px] text-slate-500 block uppercase font-bold">Trades Registrados</span>
            <span className="text-base font-extrabold text-blue-400 flex items-center gap-1.5 mt-0.5">
              <Activity className="w-4 h-4" /> {totalOperationsCount} operaciones
            </span>
          </div>

          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80">
            <span className="text-[10px] text-slate-500 block uppercase font-bold">USD acumulado de TRADES</span>
            <span className="text-base font-extrabold text-emerald-400 flex items-center gap-1.5 mt-0.5">
              <DollarSign className="w-4 h-4" /> {formatUSD(totalUsdAcrossGroups)}
            </span>
          </div>

          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80">
            <span className="text-[10px] text-slate-500 block uppercase font-bold">Bruto COP acumulado del ciclo</span>
            <span className="text-base font-extrabold text-slate-200 flex items-center gap-1.5 mt-0.5">
              {savedCop(officialSummary?.totalGrossCop ?? (cycleUserResults.length ? totalGrossCopGenerated : undefined))}
            </span>
          </div>

          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80">
            <span className="text-[10px] text-slate-500 block uppercase font-bold">{viewMode === 'preview' ? 'Perfiles financieros vigentes' : 'Inversionistas Vinculados'}</span>
            <span className="text-base font-extrabold text-amber-400 flex items-center gap-1.5 mt-0.5">
              <Users className="w-4 h-4" /> {totalInvestorsInGroups} personas
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80"><span className="text-[10px] text-slate-500 block uppercase font-bold">{viewMode === 'preview' ? 'Capital vigente de perfiles' : 'Capital operativo del ciclo'}</span><strong className="text-base text-slate-100">{savedCop(viewMode === 'historical' ? officialSummary?.currentManagedCapitalCop ?? (cycleUserResults.length ? cycleUserResults.reduce((sum,r)=>sum+Number(r.currentCycleCapitalCop ?? r.groupCapitalCop ?? r.cycleCapitalCop ?? 0),0) : undefined) : blueTotalCap+greenTotalCap+blackTotalCap)}</strong></div>
          {viewMode === 'preview' && <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80"><span className="text-[10px] text-slate-500 block uppercase font-bold">Capital operativo último cierre</span><strong className="text-base text-slate-100">{savedCop(officialSummary?.currentManagedCapitalCop ?? (cycleUserResults.length ? cycleUserResults.reduce((sum,r)=>sum+Number(r.currentCycleCapitalCop ?? r.groupCapitalCop ?? r.cycleCapitalCop ?? 0),0) : undefined))}</strong></div>}
          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80"><span className="text-[10px] text-slate-500 block uppercase font-bold">Ganancia total de participantes</span><strong className="text-base text-emerald-400">{savedCop(officialSummary?.totalUsersProfitCop ?? (cycleUserResults.length ? officialUserProfit : undefined))}</strong></div>
          <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80"><span className="text-[10px] text-slate-500 block uppercase font-bold">Comisión total Admin</span><strong className="text-base text-amber-400">{savedCop(officialSummary?.totalAdminCommissionCop ?? (cycleUserResults.length ? officialAdminCommission : undefined))}</strong></div>
        </div>
      </div>

      <SelfAdminTradingCards results={viewMode === 'preview' ? [] : cycleUserResults} mode={viewMode} />

      {isClosed && isSuperAdmin && <ConsolidatedInvestorLiquidations key={currentCycle.cycleId} cycle={currentCycle} results={cycleUserResults} profiles={dataStore.getUsers()} breakdown={closedGroupBreakdown} />}

      {/* Category Selection Cards / Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {categories.map((cat) => {
          const isSelected = selectedCategory === cat.key;
          return (
            <button
              key={cat.key}
              type="button"
              onClick={() => setSelectedCategory(cat.key)}
              className={`p-4 rounded-2xl border text-left transition cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                isSelected
                  ? cat.activeBg
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-850 hover:border-slate-700 shadow-md'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <cat.icon className={`w-4 h-4 ${cat.color}`} />
                  <span className="font-extrabold text-xs tracking-tight text-slate-100">{cat.label}</span>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-black/40 border border-slate-700/60 text-slate-200 font-bold">
                  {cat.count} {cat.count === 1 ? 'grupo' : 'grupos'}
                </span>
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 font-sans text-[10px]">{cat.rangeText}</span>
                <span className="text-slate-300 font-bold">{cat.usersCount} inv.</span>
              </div>

              {cat.totalCap > 0 && (
                <div className="mt-1 text-[11px] font-mono font-bold text-slate-400">
                  {formatCOP(cat.totalCap)}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Filter, Search & Display Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-900/60 border border-slate-800 p-3 rounded-2xl">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleExpandAll(!allDisplayedExpanded)}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
            title={allDisplayedExpanded ? 'Colapsar todos los grupos' : 'Desplegar todos los grupos'}
          >
            {allDisplayedExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{allDisplayedExpanded ? 'Colapsar Todo' : 'Desplegar Todos los Grupos'}</span>
          </button>

          <span className="text-xs text-slate-400 font-mono pl-1">
            Mostrando <strong className="text-slate-200">{displayedGroups.length}</strong> de{' '}
            <strong className="text-slate-200">{allGroups.length}</strong> grupos
          </span>
        </div>

        {/* Search input */}
        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Buscar por monto (ej: $2M), cédula o cliente..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>
      </div>

      {/* Groups List */}
      {allGroups.length === 0 ? (
        <div className="p-12 text-center border border-dashed border-slate-800 rounded-2xl bg-slate-900/30 space-y-3">
          <FolderOpen className="w-10 h-10 mx-auto text-slate-600" />
          <h3 className="text-base font-bold text-slate-200">No hay inversionistas activos</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            Las bitácoras se crearán automáticamente cuando existan inversionistas con capital asignado.
          </p>
        </div>
      ) : displayedGroups.length === 0 ? (
        <div className="p-12 text-center border border-dashed border-slate-800 rounded-2xl bg-slate-900/30 space-y-3">
          <FolderOpen className="w-10 h-10 mx-auto text-slate-600" />
          <h3 className="text-sm font-bold text-slate-300">No se encontraron grupos en este criterio</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Prueba con otro término de búsqueda o limpia el filtro de categoría.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {displayedGroups.map((group) => {
            const groupKey = `${group.category}_${group.groupCapitalCop}`;
            const isExpanded = !!expandedGroupKeys[groupKey];
            const operations = dataStore.getDailyOperations(currentCycle.cycleId, group.category, group.groupCapitalCop);
            const totalUsdAccumulated = operations.reduce(
              (sum, op) => sum + Number(op.amountUsd || 0),
              0
            );
            const isNotifyingThis = notifyingKey === groupKey;

            // Inversionistas del grupo
            const users = group.users;
            const previousOnly = users.length === 0 && operations.length > 0;
            const isIndividual = users.length === 1;
            const singleUser = isIndividual ? users[0] : null;

            // Totales acumulados del usuario durante TODO el ciclo.
            // FUENTE AUTORITATIVA: cycleUserResults.
            // El backend incrementa estos acumulados por destinatario cuando se
            // registra cada trade y el ajuste de capital NO los reinicia. Por eso
            // siguen siendo correctos aunque el usuario cambie de grupo/capital.
            const calculateUserTradeTotalsForCycle = (user: UserProfile) => {
              const storedResult = uniqueFinancialMatch(user, cycleUserResults);

              if (storedResult) {
                const initialCapital = Number(
                  storedResult.initialCycleCapitalCop ??
                  storedResult.cycleCapitalCop ??
                  0
                );

                const currentCapital = Number(
                  storedResult.currentCycleCapitalCop ??
                  storedResult.groupCapitalCop ??
                  storedResult.cycleCapitalCop ??
                  0
                );

                return {
                  usdOperated: Number(
                    storedResult.totalUsdOperated || 0
                  ),
                  grossCop: Number(
                    storedResult.totalGrossCop || 0
                  ),
                  userProfitCop: Number(
                    storedResult.userProfitCop || 0
                  ),
                  userProfitUsd: Number(
                    storedResult.userProfitUsd || 0
                  ),
                  adminCommissionCop: Number(
                    storedResult.adminCommissionCop || 0
                  ),
                  adminCommissionUsd: Number(
                    storedResult.adminCommissionUsd || 0
                  ),
                  hasPreviousCapitalTrades:
                    Number(storedResult.capitalAdjustmentCount || 0) > 0 ||
                    (
                      initialCapital > 0 &&
                      currentCapital > 0 &&
                      initialCapital !== currentCapital
                    ),
                };
              }

              if (!hasOperationalCycle) return { usdOperated: 0, grossCop: 0, userProfitCop: 0, userProfitUsd: 0, adminCommissionCop: 0, adminCommissionUsd: 0, hasPreviousCapitalTrades: false };
              // Compatibilidad de seguridad para ciclos legacy sin cycleUserResult.
              const rawUserPct =
                user.userPercentage !== undefined ? user.userPercentage : 75;
              const rawAdminPct =
                user.adminPercentage !== undefined ? user.adminPercentage : 25;
              const userPct = rawUserPct <= 1 ? rawUserPct * 100 : rawUserPct;
              const adminPct = rawAdminPct <= 1 ? rawAdminPct * 100 : rawAdminPct;
              const userKey = String(user.uid || user.id || user.userCode || '').trim();

              return allActiveOps.reduce(
                (acc, op) => {
                  const applies = dataStore
                    .resolveOperationRecipients(op, activeFinancialUsers)
                    .some(
                      (recipient) =>
                        String(
                          recipient.uid || recipient.id || recipient.userCode || ''
                        ).trim() === userKey
                    );

                  if (!applies) return acc;

                  const usd = Number(op.amountUsd || 0);
                  const grossCop = resolveOperationGrossCop(op);
                  const operationTrm = usd !== 0 ? grossCop / usd : 0;
                  const calc = calculateUserMonthlyResult(
                    usd,
                    operationTrm,
                    userPct,
                    adminPct
                  );

                  acc.usdOperated += calc.usdOperated;
                  acc.grossCop += calc.grossCop;
                  acc.userProfitCop += calc.userProfitCop;
                  acc.userProfitUsd += calc.userProfitUsd;
                  acc.adminCommissionCop += calc.adminCommissionCop;
                  acc.adminCommissionUsd += calc.adminCommissionUsd;

                  if (
                    Number(op.groupCapitalCop || 0) !== Number(group.groupCapitalCop || 0) ||
                    op.category !== group.category
                  ) {
                    acc.hasPreviousCapitalTrades = true;
                  }

                  return acc;
                },
                {
                  usdOperated: 0,
                  grossCop: 0,
                  userProfitCop: 0,
                  userProfitUsd: 0,
                  adminCommissionCop: 0,
                  adminCommissionUsd: 0,
                  hasPreviousCapitalTrades: false,
                }
              );
            };

            const cycleUserTradeRows = users.map((user) => ({
              user,
              totals: calculateUserTradeTotalsForCycle(user),
            }));

            const cycleRecipientUsersCount =
              cycleUserTradeRows.filter(
                ({ totals }) => totals.usdOperated > 0
              ).length;

            // Group card totals: saved participant accumulations, not a recalculation with current percentages.
            const verifiedGroupResults = users.map(u => uniqueFinancialMatch(u, cycleUserResults)).filter((r): r is CycleUserResult => !!r);
            const completeGroupResults = users.length > 0 && verifiedGroupResults.length === users.length;
            const historicalGroup = closedGroupBreakdown?.get(groupKey);
            const historicalRows = historicalGroup ? Array.from(historicalGroup.rows.values()) : [];
            const totalAppliedGrossCop = isClosed ? (closedGroupBreakdown ? historicalGroup?.gross ?? 0 : undefined) : completeGroupResults ? verifiedGroupResults.reduce((n,r)=>n+Number(r.totalGrossCop || 0),0) : undefined;
            const totalGroupProfitCop = isClosed ? (closedGroupBreakdown ? historicalGroup?.profit ?? 0 : undefined) : completeGroupResults ? verifiedGroupResults.reduce((n,r)=>n+Number(r.userProfitCop || 0),0) : undefined;
            const totalGroupAdminCop = isClosed ? (closedGroupBreakdown ? historicalGroup?.commission ?? 0 : undefined) : completeGroupResults ? verifiedGroupResults.reduce((n,r)=>n+Number(r.adminCommissionCop || 0),0) : undefined;

            const getCategoryBadge = (cat: BitacoraCategory) => {
              switch (cat) {
                case 'AZUL':
                  return {
                    label: 'Bitácora Azul ($2M - $9.999.999)',
                    badge: 'bg-blue-950 text-blue-300 border-blue-500/40',
                    border: 'border-blue-500/30',
                  };
                case 'VERDE':
                  return {
                    label: 'Bitácora Verde ($10M - $59.999.999)',
                    badge: 'bg-emerald-950 text-emerald-300 border-emerald-500/40',
                    border: 'border-emerald-500/30',
                  };
                case 'NEGRA':
                  return {
                    label: 'Bitácora Negra ($60M+)',
                    badge: 'bg-zinc-950 text-zinc-200 border-zinc-700',
                    border: 'border-zinc-800',
                  };
              }
            };

            const catInfo = getCategoryBadge(group.category);

            return (
              <div
                key={groupKey}
                className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-lg transition hover:border-slate-700"
              >
                {/* Main Card Header */}
                <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-950/70">
                  <div className="flex items-start sm:items-center gap-3.5">
                    <div className="w-11 h-11 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200 font-extrabold font-mono text-sm shrink-0 shadow-inner">
                      $
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${catInfo.badge}`}>
                          {catInfo.label}
                        </span>

                        <h2 className="text-base sm:text-lg font-black text-slate-100 font-mono">
                          {formatCOP(group.groupCapitalCop)}
                        </h2>

                        {isIndividual && singleUser ? (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-950/80 border border-blue-500/30 text-blue-300 flex items-center gap-1">
                            <User className="w-3 h-3" />
                            <span>Individual: {singleUser.fullName}{isSelfAdminParticipant(singleUser, dataStore.getUsers(), cycleUserResults) ? " · SuperAdmin inversionista" : ""}</span>
                          </span>
                        ) : users.length > 1 ? (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 flex items-center gap-1">
                            <Users className="w-3 h-3" />
                            <span>Grupo Multicuenta ({users.length} personas)</span>
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-950/80 border border-amber-500/30 text-amber-300">
                            {operations.length > 0 ? 'Grupo anterior · TRADES conservados' : 'Grupo Abierto (0 clientes asignados)'}
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                        <span>
                          {users.length} {users.length === 1 ? 'Inversionista vinculado' : 'Inversionistas vinculados'}
                          {isClosed && closedGroupBreakdown && <span className="text-amber-300"> · {historicalRows.length} participantes de los TRADES</span>}
                        </span>
                        <span>•</span>
                        <span className="font-mono text-blue-400 font-bold">
                          {operations.length} {operations.length === 1 ? 'trade registrado' : 'trades registrados'}
                        </span>
                        {singleUser?.documentId && (
                          <>
                            <span>•</span>
                            <span className="text-slate-400 font-mono">CC: {singleUser.documentId}</span>
                          </>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Financial Quick Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs text-left bg-slate-900/90 p-2.5 rounded-xl border border-slate-800">
                    <div>
                      <span className="text-[10px] text-slate-500 block">USD Trades:</span>
                      <span className="text-sm font-extrabold text-blue-400">
                        {formatUSD(totalUsdAccumulated)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">{isClosed ? "Bruto del grupo · cierre:" : "Bruto miembros · ciclo:"}</span>
                      <span className="text-sm font-bold text-slate-200">
                        {savedCop(totalAppliedGrossCop)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-emerald-500/80 block font-semibold">{isClosed ? "Ganancia del grupo · cierre:" : "Ganancia participantes · ciclo:"}</span>
                      <span className="text-sm font-bold text-emerald-400">
                        {savedCop(totalGroupProfitCop)}
                      </span>
                    </div>
                    <div><span className="text-[10px] text-amber-400 block font-semibold">{isClosed ? "Comisión Admin del grupo · cierre:" : "Comisión Admin · ciclo:"}</span><span className="text-sm font-bold text-amber-400">{savedCop(totalGroupAdminCop)}</span></div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center gap-2 justify-end">
                    {hasOperationalCycle && !previousOnly && <>
                    <button
                      type="button"
                      onClick={() => handleNotifyGroup(group)}
                      disabled={isNotifyingThis || isClosed || totalUsdAccumulated <= 0 || users.length === 0}
                      className="px-3 py-2 rounded-xl bg-blue-950/70 hover:bg-blue-900 border border-blue-500/30 text-blue-300 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-40"
                      title="Enviar notificación con el saldo acumulado a todos los inversionistas de este grupo"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      <span>{isNotifyingThis ? 'Enviando...' : isIndividual ? 'Notificar' : 'Notificar Grupo'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!hasOperationalCycle) {
                          setErrorToast('No hay un ciclo operativo iniciado en este momento.');
                          setTimeout(() => setErrorToast(null), 4000);
                          return;
                        }
                        setSelectedGroupForDailyOps(group);
                      }}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-blue-600/20 transition cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Registrar Trade</span>
                    </button>

                    </>}
                    {!hasOperationalCycle && viewMode === 'preview' && users.length > 0 && <button type="button" disabled className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold opacity-40 cursor-not-allowed">Registrar Trade</button>}
                    <button
                      type="button"
                      onClick={() => toggleGroupExpand(groupKey)}
                      className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1 transition cursor-pointer border border-slate-700"
                      title={isExpanded ? 'Ocultar detalles' : 'Desplegar detalles'}
                    >
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Expanded Details: Inversionistas + Historial de Trades */}
                {isExpanded && (
                  <div className="p-4 sm:p-5 border-t border-slate-800/80 bg-slate-950/90 space-y-5">
                    {/* 1. Lista de Inversionistas Beneficiarios */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                          {isIndividual ? <User className="w-4 h-4 text-blue-400" /> : <Users className="w-4 h-4 text-blue-400" />}
                          <span>
                            {isIndividual
                              ? 'Inversionista que recibe la liquidación (1 persona)'
                              : `Inversionistas con trades aplicados (${cycleRecipientUsersCount} de ${users.length})`}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[11px] font-mono text-slate-400 block">
                            Capital Base Consolidado: {users.length ? formatCOP(group.groupCapitalCop * users.length) : "Sin miembros vigentes"}
                          </span>
                          <span className="text-[9px] text-slate-500 block mt-0.5">
                            La tabla acumula todo el ciclo de referencia; el historial inferior muestra este capital. {viewMode === 'preview' && 'Capital de perfil vigente; ganancias del último cierre.'}
                          </span>
                        </div>
                      </div>

                      {users.length === 0 ? (
                        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-center text-xs text-slate-400">
                          No hay participantes en este grupo de capital {viewMode === 'historical' ? 'al cierre' : 'vigente'}. Las operaciones conservan sus destinatarios y capital originales; consulta su historial debajo.
                        </div>
                      ) : (
                        <div className="border border-slate-800 rounded-xl overflow-hidden shadow-sm">
                          <table className="w-full text-xs text-left">
                            <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800 font-mono uppercase text-[10px]">
                              <tr>
                                <th className="py-2.5 px-3">Inversionista</th>
                                <th className="py-2.5 px-3">{viewMode === 'preview' ? 'Capital vigente del perfil' : 'Capital operativo'}</th>
                                <th className="py-2.5 px-3">USD Acum. Ciclo</th>
                                <th className="py-2.5 px-3">Bruto Acum. Ciclo</th>
                                <th className="py-2.5 px-3">Ganancia Participante</th>
                                <th className="py-2.5 px-3">Comisión Admin</th>
                                <th className="py-2.5 px-3 text-center">Estado</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 font-mono">
                              {users.map((user, idx) => {
                                const calc = calculateUserTradeTotalsForCycle(user);
                                const savedResult = uniqueFinancialMatch(user, cycleUserResults);
                                const showFinancialValues = !!savedResult || hasOperationalCycle;

                                return (
                                  <tr key={user.id} className="hover:bg-slate-800/30 transition">
                                    <td className="py-2.5 px-3 font-sans">
                                      <div className="flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-md bg-blue-950 text-blue-300 text-[10px] font-bold flex items-center justify-center border border-blue-500/30">
                                          {idx + 1}
                                        </span>
                                        <div>
                                          <span className="font-bold text-slate-200 block text-xs">
                                            {user.fullName}
                                            {isSelfAdminParticipant(user, dataStore.getUsers(), cycleUserResults) && <span className="ml-2 text-[10px] text-amber-300">SuperAdmin · Inversionista</span>}
                                          </span>
                                          <span className="text-[10px] text-slate-400 font-mono">
                                            {user.userCode} {user.documentId ? `• CC ${user.documentId}` : ''}
                                          </span>
                                          {calc.hasPreviousCapitalTrades && (
                                            <span className="block text-[9px] text-amber-400/90 font-mono mt-0.5">
                                              Incluye trades con capital anterior
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3 text-slate-300 font-semibold">
                                      {formatCOP(user.currentCapital)}
                                      {savedResult && <span className="block text-[10px] text-slate-400">Inicial: {savedCop(savedResult.initialCycleCapitalCop ?? savedResult.cycleCapitalCop)} · Operativo: {savedCop(savedResult.currentCycleCapitalCop ?? savedResult.groupCapitalCop ?? savedResult.cycleCapitalCop)}</span>}
                                    </td>

                                    <td className="py-2.5 px-3 font-bold text-blue-400">
                                      {showFinancialValues ? formatUSD(calc.usdOperated) : "No disponible"}
                                    </td>

                                    <td className="py-2.5 px-3 text-slate-200">
                                      {showFinancialValues ? formatCOP(calc.grossCop) : "No disponible"}
                                    </td>

                                    <td className="py-2.5 px-3 font-bold text-emerald-400">
                                      {showFinancialValues ? formatCOP(calc.userProfitCop) : "No disponible"}
                                      <span className="block text-[10px] text-emerald-500/80 font-normal">
                                        {showFinancialValues ? formatUSD(calc.userProfitUsd) : "No disponible"}
                                      </span>
                                    </td>

                                    <td className="py-2.5 px-3 font-bold text-amber-400">
                                      {showFinancialValues ? formatCOP(calc.adminCommissionCop) : "No disponible"}
                                      <span className="block text-[10px] text-amber-500/80 font-normal">
                                        {showFinancialValues ? formatUSD(calc.adminCommissionUsd) : "No disponible"}
                                      </span>
                                    </td>

                                    <td className="py-2.5 px-3 text-center font-sans">
                                      {!showFinancialValues ? <span className="text-slate-400">Sin resultado del ciclo</span> : calc.usdOperated !== 0 ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-300 text-[10px] font-bold border border-emerald-500/30">
                                          <CheckCircle2 className="w-3 h-3" /> Aplicado
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950 text-slate-500 text-[10px] font-bold border border-slate-700">
                                          Sin trade
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {isClosed && operations.length > 0 && (closedGroupBreakdown ? <div className="space-y-2 border border-slate-800 rounded-xl p-3">
                      <h3 className="text-xs uppercase font-bold text-slate-300">Participantes originales y ganancias de este grupo</h3>
                      <p className="text-xs text-slate-400">Desglose conciliado con la liquidación definitiva. Solo operaciones de este capital; no suma otra vez las ganancias de todo el ciclo. TRM de cierre: {formatTRM(Number(currentCycle.closingTrm ?? officialSummary?.closingTrm))}.</p>
                      <div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead className="text-slate-400"><tr><th className="p-2">Inversionista</th><th className="p-2">Capital al cierre</th><th className="p-2">USD del grupo</th><th className="p-2">Bruto</th><th className="p-2">Ganancia participante</th><th className="p-2">Comisión Admin</th></tr></thead><tbody className="divide-y divide-slate-800">{historicalRows.map(row => <tr key={row.result.id}><td className="p-2">{row.result.userName || row.result.userCode}{isSelfAdminResult(row.result,dataStore.getUsers()) && <span className="block text-amber-300">SuperAdmin · Inversionista</span>}</td><td className="p-2">{savedCop(row.result.currentCycleCapitalCop ?? row.result.groupCapitalCop ?? row.result.cycleCapitalCop)}</td><td className="p-2">{formatUSD(row.usd)}</td><td className="p-2">{savedCop(row.gross)}</td><td className="p-2 text-emerald-400">{savedCop(row.profit)}</td><td className="p-2 text-amber-400">{savedCop(row.commission)}</td></tr>)}</tbody></table></div>
                    </div> : <p className="text-xs text-amber-300">Desglose del grupo pendiente de conciliación completa. Los TRADES y las liquidaciones oficiales se conservan; no se estiman importes.</p>)}
                    <ParticipantTradeHistory results={cycleUserResults.filter(r => users.some(u => matchesFinancialIdentity(u, r)) || historicalRows.some(row=>row.result.id===r.id))} operations={cycleOperations} profiles={dataStore.getUsers()} cycleId={currentCycle.cycleId} closed={isClosed} />

                    {/* 2. Historial de Operaciones Diarias del Grupo */}
                    <div className="pt-2 border-t border-slate-800/80 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                          <Activity className="w-3.5 h-3.5 text-blue-400" />
                          <span>Historial de Trades Diarios ({operations.length} registros)</span>
                        </span>

                        {hasOperationalCycle && !previousOnly && <button
                          type="button"
                          onClick={() => {
                            if (!hasOperationalCycle) {
                              setErrorToast('No hay un ciclo operativo iniciado en este momento.');
                              setTimeout(() => setErrorToast(null), 4000);
                              return;
                            }
                            setSelectedGroupForDailyOps(group);
                          }}
                          className="text-[11px] font-bold text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Agregar otro trade a este grupo</span>
                        </button>}
                      </div>

                      {operations.length === 0 ? (
                        <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 text-center text-xs text-slate-400">
                          No hay operaciones diarias registradas en este ciclo para {formatCOP(group.groupCapitalCop)}.
                        </div>
                      ) : (
                        <div className="border border-slate-800 rounded-xl overflow-hidden">
                          <table className="w-full text-xs text-left">
                            <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800 font-mono uppercase text-[10px]">
                              <tr>
                                <th className="py-2 px-3">Fecha</th>
                                <th className="py-2 px-3">Monto USD</th>
                                <th className="py-2 px-3">Equivalente COP</th>
                                <th className="py-2 px-3">Destinatario original</th><th className="py-2 px-3">Notas / Detalle</th>
                                <th className="py-2 px-3 text-right">Registrado Por</th>
                                {canVoidTrades && <th className="py-2 px-3 text-right">Acción</th>}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 font-mono">
                              {operations.map((op) => (
                                <tr key={op.id} className="hover:bg-slate-800/20 transition">
                                  <td className="py-2 px-3 text-slate-300 font-bold">{op.date}</td>
                                  <td className="py-2 px-3 font-extrabold text-blue-400">
                                    {formatUSD(op.amountUsd)}
                                  </td>
                                  <td className="py-2 px-3 text-slate-200">
                                    {formatCOP(resolveOperationGrossCop(op))}
                                  </td>
                                  <td className="py-2 px-3 text-slate-300"><TradeRecipientLabel op={op} results={cycleUserResults} profiles={dataStore.getUsers()} /></td>
                                  <td className="py-2 px-3 text-slate-400 font-sans max-w-xs truncate">
                                    {op.notes || 'Operación de trading regular'}
                                  </td>
                                  <td className="py-2 px-3 text-right text-slate-400 font-sans text-[11px]">
                                    {op.createdBy || 'Administrador'}
                                  </td>
                                  {canVoidTrades && (
                                    <td className="py-2 px-3 text-right">
                                      <button type="button" onClick={() => openVoidTrade(op)}
                                        disabled={voidLoading || !['ACTIVE', 'CONSOLIDATED'].includes(op.status || '')}
                                        title="Anular trade" aria-label={`Anular trade del ${op.date} por ${formatUSD(op.amountUsd)}`}
                                        className="inline-flex items-center justify-center rounded-lg border border-red-500/30 bg-red-950/30 p-2 text-red-400 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:cursor-not-allowed">
                                        <Trash2 className="h-4 w-4" />
                                      </button>
                                    </td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <CycleCapitalAdjustments cycleId={currentCycle.cycleId} />

      {hasOperationalCycle && tradeToVoid && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="void-trade-title">
          <div className="w-full max-w-lg rounded-2xl border border-red-500/30 bg-slate-900 p-5 sm:p-6 shadow-2xl max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center gap-3">
              <Trash2 className="h-6 w-6 text-red-400 shrink-0" />
              <div><h3 id="void-trade-title" className="text-lg font-bold text-slate-100">Anular TRADE</h3><p className="text-xs text-slate-400">Esta acción retira la operación de los resultados del ciclo.</p></div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-sm space-y-1">
              <p className="text-slate-300">{tradeToVoid.date} · {tradeToVoid.category} · {formatCOP(tradeToVoid.groupCapitalCop)}</p>
              <p className="font-mono font-bold text-blue-300">{formatUSD(tradeToVoid.amountUsd)} · {formatCOP(resolveOperationGrossCop(tradeToVoid))}</p>
              <p className="text-xs text-slate-400 break-words">{tradeToVoid.notes || 'Operación de trading regular'}</p>
            </div>
            <p className="text-xs leading-relaxed text-amber-200">Se recalcularán los resultados y se conservará el registro original en la auditoría. Las solicitudes de reinversión afectadas requerirán revisión. Si ya se notificó el trade, deberás comunicar la corrección.</p>
            <label className="block text-xs font-bold text-slate-300" htmlFor="void-trade-reason">Motivo obligatorio</label>
            <textarea id="void-trade-reason" value={voidReason} onChange={e => setVoidReason(e.target.value)} maxLength={500} rows={3} disabled={voidLoading}
              placeholder="Ej.: registro duplicado o valor incorrecto" className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-slate-100" />
            {voidError && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-950/40 p-3 text-xs text-red-200 break-words">{voidError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={voidLoading} onClick={() => setTradeToVoid(null)} className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-200 disabled:opacity-50">Cancelar</button>
              <button type="button" disabled={!canVoidTrades || voidLoading || voidReason.trim().length < 3} onClick={confirmVoidTrade}
                className="rounded-xl bg-red-700 hover:bg-red-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50 disabled:cursor-not-allowed">{voidLoading ? 'Anulando...' : 'Confirmar anulación'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Apertura de Nuevo Grupo / Trade Directo */}
      {hasOperationalCycle && showNewGroupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl relative">
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-100">Nuevo Trade / Grupo de Capital</h3>
                  <p className="text-xs text-slate-400">Apertura y registro directo para cualquier importe</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowNewGroupModal(false)}
                className="text-slate-400 hover:text-slate-200 text-sm font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateManualGroupOperation} className="space-y-4 pt-4 text-xs">
              <div>
                <label className="block font-bold text-slate-300 mb-1">Capital Base del Grupo (COP)</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: 2000000 o 10000000"
                  value={newGroupCapitalCop}
                  onChange={(e) => setNewGroupCapitalCop(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 font-mono focus:outline-none focus:border-blue-500"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">
                  Bitácoras: Azul ($2M - $9.999.999) • Verde ($10M - $59.999.999) • Negra ($60M+)
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Monto Operado (USD)</label>
                  <input
                    type="number"
                    step="any"
                    required
                    placeholder="Ej: 150"
                    value={newGroupInitialUsd}
                    onChange={(e) => setNewGroupInitialUsd(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-sm text-blue-400 font-mono font-bold focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-300 mb-1">Fecha del Trade</label>
                  <input
                    type="date"
                    required
                    value={newGroupDate}
                    onChange={(e) => setNewGroupDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-slate-200 font-mono focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Notas / Detalle de la Operación</label>
                <input
                  type="text"
                  placeholder="Ej: Trade sesión New York NASDAQ"
                  value={newGroupNotes}
                  onChange={(e) => setNewGroupNotes(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowNewGroupModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer shadow-md shadow-blue-600/20"
                >
                  Guardar y Aperturar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Daily Operations Modal */}
      {hasOperationalCycle && selectedGroupForDailyOps && (
        <DailyOperationsModal
          isOpen={!!selectedGroupForDailyOps}
          onClose={() => setSelectedGroupForDailyOps(null)}
          group={selectedGroupForDailyOps}
          cycle={currentCycle}
          adminUid={currentUser?.id || 'admin_root_uid'}
          adminName={currentUser?.fullName || 'Administrador Principal'}
        />
      )}

      {/* Excel Import Modal */}
      {hasOperationalCycle && <ExcelBitacoraImportModal
        isOpen={showExcelModal}
        onClose={() => setShowExcelModal(false)}
        cycle={currentCycle}
        adminUid={currentUser?.id || 'admin_root_uid'}
        adminName={currentUser?.fullName || 'Administrador Principal'}
        onImportSuccess={() => {
          setSuccessToast('Operaciones importadas exitosamente desde Excel.');
          setTimeout(() => setSuccessToast(null), 4000);
        }}
      />}

      {/* Adjust TRM Modal */}
      {hasOperationalCycle && <EditTRMModal isOpen={showTrmModal} onClose={() => setShowTrmModal(false)} />}

      {/* Modal: Cierre Operativo Global y Notificaciones */}
      {hasOperationalCycle && showGlobalClosureModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-4xl p-6 shadow-2xl relative max-h-[90vh] flex flex-col space-y-4">
            
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                    Resumen de Cierre Operativo Global
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold uppercase">
                      Jornada Activa
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Consolidación e informe de operaciones en todas las bitácoras (TRM: <span className="text-emerald-400 font-mono font-bold">{formatTRM(trm)} COP</span>)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGlobalClosureModal(false)}
                className="text-slate-400 hover:text-slate-200 text-sm font-bold cursor-pointer p-1"
              >
                ✕
              </button>
            </div>

            {/* Content Container with Scroll */}
            <div className="overflow-y-auto space-y-4 pr-1 text-xs">
              
              {/* KPI Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
                    <DollarSign className="w-3.5 h-3.5 text-blue-400" /> USD Operados Hoy
                  </div>
                  <div className="text-lg font-black text-blue-400 font-mono">
                    {formatUSD(globalActiveUsdTotal)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {allActiveOps.length} trades activos
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
                    <DollarSign className="w-3.5 h-3.5 text-slate-300" /> COP bruto de destinatarios a notificar
                  </div>
                  <div className="text-lg font-black text-slate-100 font-mono">
                    {formatCOP(globalActiveGrossCopTotal)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Suma de la vista previa de notificaciones
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-emerald-900/40 bg-emerald-950/10 space-y-1">
                  <div className="text-[10px] uppercase font-bold text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Ganancia destinatarios COP
                  </div>
                  <div className="text-lg font-black text-emerald-400 font-mono">
                    {formatCOP(totalClientProfitCopGlobal)}
                  </div>
                  <div className="text-[10px] text-emerald-500/80">
                    {operatedUsersList.length} inversionistas
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-amber-900/40 bg-amber-950/10 space-y-1">
                  <div className="text-[10px] uppercase font-bold text-amber-400 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-400" /> Comisión Admin COP
                  </div>
                  <div className="text-lg font-black text-amber-400 font-mono">
                    {formatCOP(totalAdminCommissionCopGlobal)}
                  </div>
                  <div className="text-[10px] text-amber-500/80">
                    Retención de plataforma
                  </div>
                </div>
              </div>

              {/* Lista de Inversionistas Operados y Notificaciones */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-200 text-xs flex items-center gap-2">
                    <Users className="w-4 h-4 text-indigo-400" />
                    <span>Inversionistas a Notificar ({operatedUsersList.length}):</span>
                  </h4>
                  <button
                    type="button"
                    onClick={handleNotifyAllGlobal}
                    className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    <span>Enviar Notificaciones Ahora</span>
                  </button>
                </div>

                {operatedUsersList.length === 0 ? (
                  <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-center text-slate-400">
                    No hay inversionistas vinculados a las operaciones activas de hoy.
                  </div>
                ) : (
                  <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-900 text-slate-400 font-mono uppercase text-[10px] border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-3">Inversionista</th>
                          <th className="py-2.5 px-3">Bitácora / Grupo</th>
                          <th className="py-2.5 px-3 text-center">% Split</th>
                          <th className="py-2.5 px-3">USD Operado</th>
                          <th className="py-2.5 px-3">Ganancia Inversionista</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 font-mono">
                        {operatedUsersList.map((item) => (
                          <tr key={item.user.id} className="hover:bg-slate-900/50 transition">
                            <td className="py-2.5 px-3 font-sans">
                              <span className="font-bold text-slate-200 block">{item.user.fullName}</span>
                              <span className="text-[10px] text-slate-400 font-mono">
                                {item.user.userCode} • {item.user.documentId ? `CC: ${item.user.documentId}` : item.user.email}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-sans">
                              <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-slate-800 text-slate-300">
                                Bitácora {item.category} ({formatCOP(item.groupCapitalCop)})
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center font-bold text-indigo-400">
                              {item.userPercentage}%
                            </td>
                            <td className="py-2.5 px-3 font-bold text-blue-400">
                              {formatUSD(item.usdOperatedGroup)}
                            </td>
                            <td className="py-2.5 px-3 font-bold text-emerald-400">
                              {formatCOP(item.userProfitCop)}
                              <span className="block text-[10px] text-emerald-500/80 font-normal">
                                {formatUSD(item.userProfitUsd)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Opción de Notificar al Consolidar */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200 font-medium">
                  <input
                    type="checkbox"
                    checked={shouldNotifyOnGlobalClose}
                    onChange={(e) => setShouldNotifyOnGlobalClose(e.target.checked)}
                    className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                  />
                  <span>Enviar automáticamente notificaciones personalizadas al confirmar el Cierre Global</span>
                </label>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowGlobalClosureModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold cursor-pointer transition text-xs"
              >
                Volver
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExecuteConsolidateAllGlobal}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs flex items-center gap-2 transition cursor-pointer shadow-lg shadow-emerald-600/20"
                >
                  <Lock className="w-4 h-4" />
                  <span>Confirmar Cierre Global y Guardar ({formatUSD(globalActiveUsdTotal)})</span>
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Modal Purga de Datos de Prueba (SuperAdmin) */}
      {hasOperationalCycle && showPurgeModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-xl w-full p-6 space-y-5 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-rose-950/80 border border-rose-800/80 flex items-center justify-center text-rose-400">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <h3 className="text-base font-bold text-slate-100">
                    Limpieza Segura de Datos de Prueba
                  </h3>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Purga autorizada para bitácoras del ciclo activo (<span className="font-mono text-slate-200">{currentCycle.cycleId}</span>).
                </p>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-rose-950 text-rose-300 border border-rose-800/60 font-bold">
                SUPERADMIN ONLY
              </span>
            </div>

            {/* Modal Content */}
            {dryRunLoading ? (
              <div className="py-12 text-center space-y-3">
                <RefreshCw className="w-8 h-8 mx-auto text-rose-400 animate-spin" />
                <p className="text-sm font-semibold text-slate-300">Auditoría en curso...</p>
                <p className="text-xs text-slate-500">
                  Comprobando restricciones de seguridad e integridad del ciclo activo.
                </p>
              </div>
            ) : dryRunResult ? (
              <div className="space-y-4">
                {/* Audit summary card */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between text-xs font-mono border-b border-slate-800/80 pb-2">
                    <span className="text-slate-400">Ciclo Objetivo:</span>
                    <span className="text-slate-200 font-bold">
                      {dryRunResult.preview?.cycleId} ({dryRunResult.preview?.cycleStatus})
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono">
                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-500 block uppercase">Inversionistas</span>
                      <span className={`text-sm font-bold ${dryRunResult.preview?.activeInvestorCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                        {dryRunResult.preview?.activeInvestorCount} activos
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-500 block uppercase">Trades / Operaciones</span>
                      <span className="text-sm font-bold text-slate-200">
                        {dryRunResult.preview?.dailyOperations}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-500 block uppercase">Resultados de Ciclo</span>
                      <span className="text-sm font-bold text-slate-200">
                        {dryRunResult.preview?.cycleUserResults}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-500 block uppercase">Grupos de Capital</span>
                      <span className="text-sm font-bold text-slate-200">
                        {dryRunResult.preview?.cycleGroupCalculations}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-500 block uppercase">Notificaciones</span>
                      <span className="text-sm font-bold text-slate-200">
                        {dryRunResult.preview?.tradingNotifications}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-800/40">
                      <span className="text-[10px] text-rose-300 block uppercase font-bold">Total a Limpiar</span>
                      <span className="text-sm font-extrabold text-rose-300">
                        {dryRunResult.preview?.totalDocuments} docs
                      </span>
                    </div>
                  </div>
                </div>

                {/* Status-specific warning/confirmation block */}
                {dryRunResult.preview?.activeInvestorCount > 0 ? (
                  <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/50 text-rose-200 text-xs space-y-1.5">
                    <div className="flex items-center gap-2 font-bold text-rose-300">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                      <span>Acción Bloqueada por Seguridad</span>
                    </div>
                    <p className="leading-relaxed text-slate-300">
                      Existen <strong className="text-rose-300">{dryRunResult.preview?.activeInvestorCount} inversionista(s) activo(s)</strong> con capital asignado en el sistema. Por directriz institucional, la purga de datos de bitácoras de prueba solo se permite cuando hay 0 inversionistas activos.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/40 text-xs space-y-2">
                      <div className="flex items-center gap-2 font-bold text-amber-300">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>Confirmación Obligatoria</span>
                      </div>
                      <p className="text-slate-300 leading-relaxed">
                        Se eliminarán permanentemente los <strong className="text-amber-300">{dryRunResult.preview?.totalDocuments}</strong> registros de prueba del ciclo activo. Las cuentas de usuario y los ciclos cerrados permanecerán intactos.
                      </p>
                      <p className="text-slate-400 text-[11px]">
                        Para confirmar, escribe exactamente: <code className="text-amber-200 bg-amber-950/80 px-1.5 py-0.5 rounded font-bold font-mono">LIMPIAR BITÁCORAS DE PRUEBA</code>
                      </p>
                    </div>

                    <div>
                      <input
                        type="text"
                        value={purgeConfirmationInput}
                        onChange={(e) => setPurgeConfirmationInput(e.target.value)}
                        placeholder="LIMPIAR BITÁCORAS DE PRUEBA"
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-600 font-mono focus:outline-none focus:border-rose-500"
                      />
                    </div>
                  </div>
                )}

                {purgeError && (
                  <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-600/50 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{purgeError}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 text-center text-rose-400 text-xs">
                {purgeError || 'No se pudo cargar la vista previa.'}
              </div>
            )}

            {/* Modal Footer */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowPurgeModal(false)}
                disabled={isPurging}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold transition text-xs cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={handleExecutePurge}
                disabled={
                  dryRunLoading ||
                  !dryRunResult ||
                  dryRunResult.preview?.activeInvestorCount > 0 ||
                  purgeConfirmationInput !== 'LIMPIAR BITÁCORAS DE PRUEBA' ||
                  isPurging
                }
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs flex items-center gap-2 transition cursor-pointer shadow-lg shadow-rose-600/20"
              >
                {isPurging ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Purgando registros...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Ejecutar Limpieza</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};


// The operating cycle is never inferred from a historical fallback.
function isOperationalBitacoraCycle(cycle: MonthlyCycle | undefined, operationalId: string | null | undefined): cycle is MonthlyCycle {
  return !!cycle && !!operationalId && cycle.cycleId === operationalId &&
    (cycle.status === 'OPEN' || cycle.status === 'REOPENED') &&
    cycle.operationalStatus === 'STARTED' && !cycle.isClosing && !cycle.isStarting;
}

function isSelfAdminProfile(user: UserProfile): boolean {
  return user.role === 'ADMIN' && user.participatesInTrading === true && user.commissionMode === 'SELF_ADMIN';
}

type FinancialIdentity = { id?: string; uid?: string; userId?: string; userUid?: string; userCode?: string };
type ParticipantSnapshot = CycleUserResult & { participantRole?: string; commissionMode?: string; participatesInTrading?: boolean };

// Match exact identifiers, never the name or a guessed capital. Do not treat an ADM prefix as authorization.
function matchesFinancialIdentity(a: FinancialIdentity, b: FinancialIdentity): boolean {
  const ids = [a.uid, a.userUid, a.userId, a.id].filter(Boolean);
  const otherIds = [b.uid, b.userUid, b.userId, b.id].filter(Boolean);
  if (ids.some(id => otherIds.includes(id))) return true;
  return false;
}

function uniqueFinancialMatch<T extends FinancialIdentity>(identity: FinancialIdentity, candidates: T[]): T | undefined {
  const exact = candidates.filter(candidate => matchesFinancialIdentity(identity, candidate));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1 || !identity.userCode) return undefined;
  const code = candidates.filter(candidate => candidate.userCode && candidate.userCode === identity.userCode);
  return code.length === 1 ? code[0] : undefined;
}

function isSelfAdminResult(result: CycleUserResult, profiles: UserProfile[]): boolean {
  const snapshot = result as ParticipantSnapshot;
  if (snapshot.commissionMode === 'SELF_ADMIN' && snapshot.participantRole === 'ADMIN') return true;
  if ((snapshot.commissionMode && snapshot.commissionMode !== 'SELF_ADMIN') ||
      (snapshot.participantRole && snapshot.participantRole !== 'ADMIN')) return false;
  const profile = uniqueFinancialMatch(result, profiles);
  return !!profile && isSelfAdminProfile(profile);
}

function isSelfAdminParticipant(user: UserProfile, profiles: UserProfile[], results: CycleUserResult[]): boolean {
  const result = uniqueFinancialMatch(user, results);
  return result ? isSelfAdminResult(result, profiles) : isSelfAdminProfile(user);
}

function groupHistoricalBitacoras(ops: DailyGroupOperation[], results: CycleUserResult[]) {
  type HistoricalGroup = { category: BitacoraCategory; capital: number; ops: DailyGroupOperation[]; results: CycleUserResult[] };
  const groups = new Map<string, HistoricalGroup>();
  const ensure = (category: BitacoraCategory, capital: number) => {
    const key = `${category}_${capital}`;
    if (!groups.has(key)) groups.set(key, { category, capital, ops: [], results: [] });
    return groups.get(key)!;
  };
  ops.forEach(op => ensure(op.category, Number(op.groupCapitalCop)).ops.push(op));
  results.forEach(result => ensure(result.cycleCategory, Number(result.currentCycleCapitalCop ?? result.groupCapitalCop ?? result.cycleCapitalCop)).results.push(result));
  const order = { AZUL: 0, VERDE: 1, NEGRA: 2 };
  return Array.from(groups.values()).sort((a, b) => order[a.category] - order[b.category] || a.capital - b.capital);
}

// Retain the original card layout in every mode. Historical-only groups contain no invented participants.
function buildClassicGroups(original: Record<BitacoraCategory, CategoryGroupInfo[]>, operations: DailyGroupOperation[], previewUsers?: UserProfile[]) {
  const grouped: Record<BitacoraCategory, CategoryGroupInfo[]> = { AZUL: [], VERDE: [], NEGRA: [] };
  const emptyGroup = (category: BitacoraCategory, groupCapitalCop: number): CategoryGroupInfo => ({category,groupCapitalCop,users:[],isCalculated:false,totalUsdApplied:0,totalCopPerUser:0,totalUsersProfitCop:0,totalAdminCommissionCop:0});
  const ensure = (cat: BitacoraCategory, capital: number) => {
    let group = grouped[cat].find(g => g.groupCapitalCop === capital);
    if (!group) { group = emptyGroup(cat, capital); grouped[cat].push(group); }
    return group;
  };
  if (previewUsers) {
    previewUsers.forEach(u => { const capital = Number(u.currentCapital); if (Number.isFinite(capital) && capital > 0) ensure(u.category || getCategoryForCapital(capital),capital).users.push(u); });
  } else {
    (['AZUL','VERDE','NEGRA'] as BitacoraCategory[]).forEach(cat => { grouped[cat] = [...(original[cat] || [])]; });
  }
  operations.forEach(op => { if (grouped[op.category] && Number.isFinite(Number(op.groupCapitalCop))) ensure(op.category, Number(op.groupCapitalCop)); });
  Object.values(grouped).forEach(groups => groups.sort((a,b)=>a.groupCapitalCop-b.groupCapitalCop));
  return grouped;
}
function tradeRecipientScope(op: DailyGroupOperation): string {
  const count = new Set(op.authorizedUids || []).size;
  if (op.targetType === 'INDIVIDUAL' || op.userUid || op.userId) return 'Individual';
  if (op.targetType === 'GLOBAL') return 'Global';
  if (op.targetType === 'CATEGORY') return 'Categoría';
  if (op.targetType === 'CUSTOM_GROUP') return `Grupo / selección · ${count || 'sin lista'} destinatarios`;
  return count ? `Destinatarios registrados: ${count}` : 'Alcance no registrado';
}
const TradeRecipientLabel: React.FC<{op: DailyGroupOperation; results: CycleUserResult[]; profiles: UserProfile[]}> = ({op,results,profiles}) => {
  const matches = results.filter(r => persistedParticipantTrades(r,profiles,[op],op.cycleId).length > 0);
  return <span>{tradeRecipientScope(op)}{matches.length > 0 && <span className="block text-[10px] text-slate-400">{matches.map(r=>r.userName || r.userCode).join(' · ')}</span>}</span>;
};

// Read-only attribution of closed-cycle totals to original trade groups.
// A complete reconciliation is mandatory; no current capital or percentage fallback.
function reconcileClosedTradeGroups(cycle: MonthlyCycle, operations: DailyGroupOperation[], results: CycleUserResult[], profiles: UserProfile[], summary?: import('../types').CycleFinancialSummary) {
  type Amounts = { usd: number; gross: number; profit: number; commission: number };
  type Row = Amounts & { result: CycleUserResult };
  type Group = Amounts & { rows: Map<number, Row> };
  const zero = (): Amounts => ({usd:0,gross:0,profit:0,commission:0});
  const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const near = (a: unknown,b: unknown,tolerance = .01) => numeric(a) && numeric(b) && Math.abs(a-b) <= tolerance;
  const rate = (v: unknown) => numeric(v) && v >= 0 && v <= 100 ? (v > 1 ? v / 100 : v) : undefined;
  const trm = cycle.closingTrm ?? summary?.closingTrm;
  if (cycle.status !== 'CLOSED' || !summary || summary.cycleId !== cycle.cycleId || !numeric(trm) || trm <= 0 || !near(trm,summary.closingTrm) || !results.length) return undefined;
  const ids = (r: FinancialIdentity) => [r.id,r.uid,r.userId,r.userUid].filter((v): v is string => typeof v === 'string' && v.length > 0);
  const aliases = new Map<string, Set<number>>();
  const seenResults = new Set<string>();
  const percentages: {u:number;a:number}[] = [];
  for (const [i,r] of results.entries()) {
    if (r.cycleId !== cycle.cycleId || r.isCycleClosed !== true || !r.id || seenResults.has(r.id)) return undefined;
    seenResults.add(r.id);
    const u = rate(r.userPercentage), a = rate(r.adminPercentage);
    if (u === undefined || a === undefined || !near(u+a,1,1e-8)) return undefined;
    percentages.push({u,a});
    const keys = new Set(ids(r));
    const matches = profiles.filter(p=>ids(p).some(k=>keys.has(k)));
    if (matches.length > 1) return undefined;
    if (matches.length === 1) ids(matches[0]).forEach(k=>keys.add(k));
    for (const k of keys) { if (!aliases.has(k)) aliases.set(k,new Set()); aliases.get(k)!.add(i); }
  }
  if (Array.from(aliases.values()).some(v=>v.size!==1)) return undefined;
  const groups = new Map<string,Group>();
  const userUsd = results.map(()=>0);
  const seenOps = new Set<string>();
  for (const op of operations) {
    const recipients = op.authorizedUids;
    if (op.cycleId !== cycle.cycleId || !op.id || seenOps.has(op.id) || !numeric(op.amountUsd) || !numeric(op.groupCapitalCop) || op.groupCapitalCop <= 0 || !['AZUL','VERDE','NEGRA'].includes(op.category) || op.isPublicToActiveUsers === true || !Array.isArray(recipients) || !recipients.length || new Set(recipients).size !== recipients.length) return undefined;
    seenOps.add(op.id);
    const matched = recipients.map(k=>aliases.get(k));
    if (matched.some(m=>!m || m.size!==1)) return undefined;
    const targets = matched.map(m=>Array.from(m!)[0]);
    if (new Set(targets).size !== targets.length || (op.targetType === 'INDIVIDUAL' && targets.length !== 1)) return undefined;
    for (const direct of [op.userUid,op.userId].filter(Boolean)) {
      const m = aliases.get(direct!); if (!m || m.size !== 1 || targets.length !== 1 || !m.has(targets[0])) return undefined;
    }
    const key = `${op.category}_${op.groupCapitalCop}`;
    if (!groups.has(key)) groups.set(key,{...zero(),rows:new Map()});
    const group = groups.get(key)!;
    for (const i of targets) {
      userUsd[i] += op.amountUsd;
      if (!group.rows.has(i)) group.rows.set(i,{...zero(),result:results[i]});
      group.rows.get(i)!.usd += op.amountUsd;
    }
  }
  for (const [i,r] of results.entries()) {
    const gross=userUsd[i]*trm;
    if (!near(userUsd[i],r.totalUsdOperated,1e-6) || !near(gross,r.totalGrossCop) || !near(gross*percentages[i].u,r.userProfitCop) || !near(gross*percentages[i].a,r.adminCommissionCop)) return undefined;
  }
  if (!near(results.reduce((s,r)=>s+r.totalGrossCop,0),summary.totalGrossCop) || !near(results.reduce((s,r)=>s+r.userProfitCop,0),summary.totalUsersProfitCop) || !near(results.reduce((s,r)=>s+r.adminCommissionCop,0),summary.totalAdminCommissionCop)) return undefined;
  for (const group of groups.values()) for (const [i,row] of group.rows) {
    row.gross=row.usd*trm; row.profit=row.gross*percentages[i].u; row.commission=row.gross*percentages[i].a;
    group.usd+=row.usd; group.gross+=row.gross; group.profit+=row.profit; group.commission+=row.commission;
  }
  const totals = Array.from(groups.values()).reduce((s,g)=>({gross:s.gross+g.gross,profit:s.profit+g.profit,commission:s.commission+g.commission}),{gross:0,profit:0,commission:0});
  if (!near(totals.gross,summary.totalGrossCop) || !near(totals.profit,summary.totalUsersProfitCop) || !near(totals.commission,summary.totalAdminCommissionCop)) return undefined;
  return groups;
}

// A single official liquidation per participant, independent of the current group.
// The reconciled breakdown is explanatory only. No disbursement, write or new calculation of the official profit.
function consolidatedInvestorRows(results: CycleUserResult[], breakdown: ReturnType<typeof reconcileClosedTradeGroups>) {
  if (!breakdown) return undefined;
  return results.map((result, i) => {
    const initial = result.initialCycleCapitalCop ?? result.cycleCapitalCop;
    const final = result.currentCycleCapitalCop ?? result.groupCapitalCop ?? result.cycleCapitalCop;
    const groups = Array.from(breakdown.entries()).flatMap(([key, group]) => {
      const row = group.rows.get(i);
      return row && row.result.id === result.id ? [{key, ...row}] : [];
    });
    const changed = initial !== final || Number(result.capitalAdjustmentCount || 0) > 0 || groups.some(g => g.key !== `${result.cycleCategory}_${final}`);
    return {result, initial, final, changed, groups};
  });
}

const ConsolidatedInvestorLiquidations: React.FC<{cycle: MonthlyCycle; results: CycleUserResult[]; profiles: UserProfile[]; breakdown: ReturnType<typeof reconcileClosedTradeGroups>}> = ({cycle, results, profiles, breakdown}) => {
  const {isSuperAdmin} = useAuth();
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [queryText, setQueryText] = useState('');
  if (!isSuperAdmin || cycle.status !== 'CLOSED') return null;
  const rows = consolidatedInvestorRows(results, breakdown);
  const q = queryText.trim().toLowerCase();
  const filtered = (rows ?? []).filter(row => (!onlyChanged || row.changed) && (!q || `${row.result.userName || ''} ${row.result.userCode || ''} ${row.initial} ${row.final}`.toLowerCase().includes(q))).sort((a,b)=>String(a.result.userName || a.result.userCode || '').localeCompare(String(b.result.userName || b.result.userCode || ''),'es'));
  return <details className="rounded-2xl border border-emerald-500/30 bg-slate-900 p-4 space-y-3 text-slate-100">
    <summary className="cursor-pointer font-bold text-sm text-emerald-300">Liquidación consolidada por inversionista · Ganancias del ciclo</summary>
    <p className="text-xs text-slate-400">{cycle.name}. Una sola liquidación oficial por persona, aunque haya cambiado varias veces de capital o bitácora. El desglose usa el capital original de cada TRADE y la TRM definitiva del cierre.</p>
    <p className="text-xs text-amber-300">Ganancia liquidada no equivale a saldo pendiente de pago. Antes de consignar, concilia reinversiones y desembolsos registrados y transferencias reales. El SuperAdmin participa con ganancias propias; no se suman sus comisiones administrativas al pago individual.</p>
    {!rows ? <p className="text-xs text-amber-300">No se ha verificado la conciliación completa de este ciclo. Consulta el informe oficial y no uses este desglose para pagos.</p> : <>
      <div className="flex flex-wrap items-center gap-3 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={onlyChanged} onChange={e=>setOnlyChanged(e.target.checked)} /> Solo inversionistas con cambios de capital / grupo</label><input aria-label="Buscar liquidación individual" placeholder="Buscar nombre, código o capital" className="rounded-lg border border-slate-700 bg-slate-950 p-2 flex-1 min-w-[180px]" value={queryText} onChange={e=>setQueryText(e.target.value)} /><span className="text-slate-400">{filtered.length} de {rows.length} liquidaciones · {rows.filter(r=>r.changed).length} con cambios identificados</span></div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs"><div className="bg-slate-950 rounded-lg p-3">Ganancia oficial de la selección<strong className="block text-emerald-300">{savedCop(filtered.reduce((s,r)=>s+r.result.userProfitCop,0))}</strong></div><div className="bg-slate-950 rounded-lg p-3">Comisión administrativa de la selección<strong className="block text-amber-300">{savedCop(filtered.reduce((s,r)=>s+r.result.adminCommissionCop,0))}</strong></div><div className="bg-slate-950 rounded-lg p-3">TRM definitiva<strong className="block">{cycle.closingTrm != null ? formatTRM(cycle.closingTrm) : 'Consultar resumen oficial'}</strong></div></div>
      {!filtered.length && <p className="text-xs text-slate-400">No hay coincidencias. Desactiva el filtro para consultar todos los participantes.</p>}
      <div className="overflow-x-auto"><table className="w-full text-left text-xs min-w-[860px]"><thead className="text-slate-400"><tr><th className="p-2">Inversionista</th><th className="p-2">Capital inicial</th><th className="p-2">Capital al cierre</th><th className="p-2">USD todo el ciclo</th><th className="p-2">Bruto oficial</th><th className="p-2">Ganancia oficial total</th><th className="p-2">Comisión Admin</th><th className="p-2">Desglose</th></tr></thead><tbody className="divide-y divide-slate-800">{filtered.map(({result,initial,final,groups})=><tr key={result.id}><td className="p-2"><strong>{result.userName || result.userCode || 'Identidad sin nombre'}</strong><span className="block text-slate-400">{result.userCode}</span>{isSelfAdminResult(result,profiles) && <span className="block text-amber-300">SuperAdmin · Ganancia propia</span>}</td><td className="p-2">{savedCop(initial)}</td><td className="p-2">{savedCop(final)}</td><td className="p-2">{formatUSD(result.totalUsdOperated)}</td><td className="p-2">{savedCop(result.totalGrossCop)}</td><td className="p-2 text-emerald-300 font-bold">{savedCop(result.userProfitCop)}</td><td className="p-2 text-amber-300">{savedCop(result.adminCommissionCop)}</td><td className="p-2"><details><summary className="cursor-pointer text-blue-300">Ver {groups.length} grupos</summary>{groups.map(g=><div key={g.key} className="border border-slate-800 rounded-lg p-2 my-1 space-y-1"><strong>{g.key.split('_')[0]} · {savedCop(Number(g.key.split('_')[1]))}</strong><div>USD: {formatUSD(g.usd)}</div><div>Bruto: {savedCop(g.gross)}</div><div className="text-emerald-300">Ganancia: {savedCop(g.profit)}</div><div className="text-amber-300">Comisión: {savedCop(g.commission)}</div></div>)}{!groups.length && <span className="text-slate-400">Sin operaciones atribuidas.</span>}</details></td></tr>)}</tbody></table></div>
    </>}
  </details>;
};

const BITACORA_CATEGORIES: BitacoraCategory[] = ['AZUL', 'VERDE', 'NEGRA'];
const categoryStyle = (category: BitacoraCategory) => category === 'AZUL' ? 'text-blue-300 border-blue-500/30 bg-blue-950/40' : category === 'VERDE' ? 'text-emerald-300 border-emerald-500/30 bg-emerald-950/40' : 'text-slate-200 border-slate-600 bg-slate-950/60';
const savedCop = (value: number | null | undefined) => value != null && Number.isFinite(Number(value)) ? formatCOP(Number(value)) : 'No disponible';

// Only persisted recipient IDs can associate a TRADE with a participant across capital changes.
// Do not infer membership from current capital, category, or a display name.
function persistedParticipantTrades(result: CycleUserResult, profiles: UserProfile[], operations: DailyGroupOperation[], cycleId: string): DailyGroupOperation[] {
  if (!cycleId || result.cycleId !== cycleId) return [];
  const ids = new Set([result.userId, result.userUid].filter((id): id is string => !!id));
  const matches = profiles.filter(p => [p.id, p.uid].some(id => !!id && ids.has(id)));
  if (matches.length === 1) [matches[0].id, matches[0].uid].forEach(id => { if (id) ids.add(id); });
  const seen = new Set<string>();
  return operations.filter(op => {
    if (op.cycleId !== cycleId || seen.has(op.id)) return false;
    const direct = op.userUid || op.userId;
    const applies = direct || op.targetType === 'INDIVIDUAL'
      ? !!direct && ids.has(direct)
      : Array.isArray(op.authorizedUids) && op.authorizedUids.some(id => ids.has(id));
    if (applies) seen.add(op.id);
    return applies;
  });
}

const ParticipantTradeHistory: React.FC<{results: CycleUserResult[]; operations: DailyGroupOperation[]; profiles: UserProfile[]; cycleId: string; closed: boolean}> = ({results, operations, profiles, cycleId, closed}) => {
  if (!results.length) return null;
  return <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-3">
    <h3 className="font-bold text-sm text-blue-200">TRADES y capitales por inversionista · Todo el ciclo</h3>
    <p className="text-xs text-slate-400">Incluye operaciones de capitales y bitácoras anteriores cuando sus destinatarios están registrados. Los TRADES sin destinatario individual verificable siguen disponibles en el historial del grupo original. Los valores oficiales se muestran una sola vez y no se recalculan con el capital vigente.</p>
    {results.filter(r => r.cycleId === cycleId).map(r => {
      const trades = persistedParticipantTrades(r, profiles, operations, cycleId);
      const profileMatches = profiles.filter(p => [p.id,p.uid].some(id => !!id && (id === r.userUid || id === r.userId)));
      const profile = profileMatches.length === 1 ? profileMatches[0] : undefined;
      const capital = r.currentCycleCapitalCop ?? r.groupCapitalCop ?? r.cycleCapitalCop;
      const prior = trades.filter(op => Number(op.groupCapitalCop) !== Number(capital) || op.category !== r.cycleCategory);
      return <details key={r.id} className="rounded-lg border border-slate-800 p-3">
        <summary className="cursor-pointer text-xs flex flex-wrap gap-2 items-center"><strong>{r.userName} · {r.userCode}</strong>{isSelfAdminResult(r,profiles) && <span className="text-amber-300">SuperAdmin · Inversionista</span>}<span className="text-slate-400">{trades.length} TRADES vinculados · {prior.length} con capital/bitácora anterior</span><span className="ml-auto text-blue-300">Ver capitales y TRADES</span></summary>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs text-slate-400 py-3">
          <div>Capital inicial<strong className="block text-slate-100">{savedCop(r.initialCycleCapitalCop ?? r.cycleCapitalCop)}</strong></div>
          <div>{closed ? 'Capital operativo al cierre' : 'Capital operativo del ciclo'}<strong className="block text-slate-100">{savedCop(capital)}</strong></div>
          <div>Capital vigente del perfil<strong className="block text-slate-100">{savedCop(profile?.currentCapital)}</strong></div>
          <div>Ajustes registrados en resultado<strong className="block text-slate-100">{r.capitalAdjustmentCount ?? 'No disponible'}</strong></div>
          <div>Ganancia propia acumulada<strong className="block text-emerald-300">{savedCop(r.userProfitCop)}</strong></div>
          <div>Comisión sobre sus operaciones<strong className="block text-slate-100">{savedCop(r.adminCommissionCop)}</strong></div>
        </div>
        {trades.length ? <div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead className="text-slate-400"><tr><th className="p-2">Fecha</th><th className="p-2">Bitácora original</th><th className="p-2">Capital del TRADE</th><th className="p-2">USD</th><th className="p-2">COP registrado</th><th className="p-2">TRM registrada</th><th className="p-2">Destinatario original</th><th className="p-2">Detalle</th></tr></thead><tbody className="divide-y divide-slate-800">{trades.map(op => <tr key={op.id}><td className="p-2">{op.date}</td><td className="p-2">{op.category}</td><td className="p-2">{savedCop(op.groupCapitalCop)}{(Number(op.groupCapitalCop) !== Number(capital) || op.category !== r.cycleCategory) && <span className="block text-amber-300">Grupo anterior / distinto</span>}</td><td className="p-2">{formatUSD(op.amountUsd)}</td><td className="p-2">{savedCop(op.grossCop)}</td><td className="p-2">{op.trmUsed != null ? formatTRM(op.trmUsed) : 'No disponible'}</td><td className="p-2">{tradeRecipientScope(op)}</td><td className="p-2">{op.notes || '—'}</td></tr>)}</tbody></table></div> : <p className="text-xs text-slate-400">No hay TRADES con destinatario individual verificable en los datos cargados. Consulta también los grupos originales.</p>}
      </details>;
    })}
  </section>;
};

// One read-only, cycle-scoped subscription. Firestore rules still enforce administrator access.
// Never show stale records from a previously selected cycle, including on query errors.
const CycleCapitalAdjustments: React.FC<{cycleId: string}> = ({cycleId}) => {
  const {isSuperAdmin} = useAuth();
  const [state, setState] = useState<{cycleId: string; status: 'loading' | 'ready' | 'error'; rows: CapitalAdjustment[]}>({cycleId: '', status: 'loading', rows: []});
  const [search, setSearch] = useState('');
  useEffect(() => {
    if (!isSuperAdmin || !cycleId) return;
    let active = true;
    setState({cycleId, status:'loading', rows:[]});
    setSearch('');
    const unsubscribe = onSnapshot(query(collection(db, 'capitalAdjustments'), where('cycleId', '==', cycleId)), snap => {
      if (!active) return;
      const rows = snap.docs.map(d => ({...d.data(), id:d.id} as CapitalAdjustment)).filter(r => r.cycleId === cycleId).sort((a,b) => String(a.effectiveAt || '').localeCompare(String(b.effectiveAt || '')));
      setState({cycleId, status:'ready', rows});
    }, () => { if (active) setState({cycleId, status:'error', rows:[]}); });
    return () => { active = false; unsubscribe(); };
  }, [cycleId, isSuperAdmin]);
  if (!isSuperAdmin || !cycleId) return null;
  const ready = state.cycleId === cycleId && state.status === 'ready';
  const rows = ready ? state.rows : [];
  const q = search.trim().toLowerCase();
  const visible = rows.filter(r => !q || `${r.userCode || ''} ${r.userName || ''} ${r.previousCapitalCop} ${r.newCapitalCop} ${r.previousCategory || ''} ${r.newCategory || ''}`.toLowerCase().includes(q));
  return <details className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-slate-200">
    <summary className="cursor-pointer font-bold text-sm">Historial de ajustes de capital registrados {ready ? `(${rows.length})` : ''}</summary>
    <p className="text-xs text-slate-400 my-3">Registros originales de Firestore de este ciclo. Un cambio directo de perfil sin ajuste registrado no se inventa ni se transforma en un movimiento del ciclo.</p>
    {state.cycleId === cycleId && state.status === 'error' ? <p className="text-xs text-amber-300">No se pudo consultar los ajustes. Verifica conexión y permisos.</p> : !ready ? <p className="text-xs text-slate-400">Consultando ajustes del ciclo...</p> : <>
      <input aria-label="Buscar ajuste de capital" className="w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-xs mb-3" placeholder="Buscar inversionista, código, capital o bitácora" value={search} onChange={e=>setSearch(e.target.value)} />
      {visible.length ? <div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead className="text-slate-400"><tr><th className="p-2">Fecha registrada</th><th className="p-2">Inversionista</th><th className="p-2">Capital anterior</th><th className="p-2">Capital nuevo</th><th className="p-2">Motivo</th></tr></thead><tbody className="divide-y divide-slate-800">{visible.map(r => <tr key={r.id}><td className="p-2">{r.effectiveAt || 'No disponible'}</td><td className="p-2">{r.userName} · {r.userCode}</td><td className="p-2">{savedCop(r.previousCapitalCop)}<span className="block text-slate-400">{r.previousCategory}</span></td><td className="p-2">{savedCop(r.newCapitalCop)}<span className="block text-slate-400">{r.newCategory}</span></td><td className="p-2">{r.reason || '—'}</td></tr>)}</tbody></table></div> : <p className="text-xs text-slate-400">{rows.length ? 'No hay coincidencias.' : 'No hay ajustes registrados para este ciclo.'}</p>}
    </>}
  </details>;
};

const SelfAdminTradingCards: React.FC<{results: CycleUserResult[]; mode: 'historical' | 'operational' | 'preview'}> = ({ results, mode }) => {
  const profiles = dataStore.getUsers();
  const activeProfiles = dataStore.getActiveUsers().filter(isSelfAdminProfile);
  const lastClosed = mode === 'preview' ? dataStore.getLatestClosedCycle() : undefined;
  const lastClosedResults = lastClosed ? dataStore.getUserResults(lastClosed.cycleId).filter(r => r.isCycleClosed === true) : [];
  // Closed results are read exclusively from the selected cycle. Current capital is never a historical substitute.
  const rows = mode === 'preview' ? activeProfiles.map(profile => ({ profile, result: undefined as CycleUserResult | undefined })) :
    results.filter(result => isSelfAdminResult(result, profiles)).map(result => ({ result, profile: uniqueFinancialMatch(result, profiles) }));
  if (!rows.length) return <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-xs text-slate-400">SuperAdmin inversionista: {mode === 'preview' ? 'no hay un perfil participante activo identificado.' : 'no hay una liquidación individual de SuperAdmin identificada en este ciclo.'}</div>;
  return <div className="space-y-3">{rows.map(({ profile, result }) => <section key={result?.id || profile?.id} className="rounded-2xl border border-amber-500/30 bg-slate-900 p-4 space-y-3">
    <h2 className="font-bold text-amber-200">SuperAdmin · Inversionista <span className="text-xs font-normal text-slate-400">{result?.userName || profile?.fullName}</span></h2>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs text-slate-400">
      <div>{mode === 'historical' ? 'Capital operativo al cierre' : mode === 'operational' ? 'Capital operativo del ciclo' : 'Capital vigente del perfil'}<strong className="block text-base text-slate-100">{savedCop(result ? result.currentCycleCapitalCop ?? result.groupCapitalCop ?? result.cycleCapitalCop : profile?.currentCapital)}</strong></div>
      {result && <div>Capital inicial del ciclo<strong className="block text-base text-slate-100">{savedCop(result.initialCycleCapitalCop ?? result.cycleCapitalCop)}</strong></div>}
      <div>{mode === 'historical' ? 'Ganancia propia liquidada' : 'Ganancia propia del ciclo'}<strong className="block text-base text-emerald-300">{result ? savedCop(result.userProfitCop) : 'Sin ciclo iniciado'}</strong></div>
      <div>Comisión sobre sus propias operaciones<strong className="block text-base text-slate-100">{result ? savedCop(result.adminCommissionCop) : 'No aplica todavía'}</strong></div>
      {mode === 'preview' && profile && lastClosed && <div>Ganancia propia último cierre ({lastClosed.name})<strong className="block text-base text-emerald-300">{savedCop(uniqueFinancialMatch(profile, lastClosedResults)?.userProfitCop)}</strong></div>}
      {mode === 'historical' && profile && <div>Capital vigente del perfil (no histórico)<strong className="block text-base text-slate-100">{savedCop(profile.currentCapital)}</strong></div>}
    </div>
    <p className="text-[11px] text-slate-400">La ganancia de su inversión es independiente de las comisiones administrativas de los demás inversionistas. No se suman nuevamente a los totales.</p>
  </section>)}</div>;
};

// Preview only: the current roster is visible while the next cycle is absent or PREPARING.
// No modal, no callable, no historical fallback and no fabricated zero profits.
const PreparingBitacoraPreview: React.FC<AdminBitacoraViewProps & { preparing?: MonthlyCycle; blocked?: MonthlyCycle }> = ({ onNavigate, preparing, blocked }) => {
  const [category, setCategory] = useState<BitacoraCategory | 'ALL'>('ALL');
  const [query, setQuery] = useState('');
  const users = dataStore.getActiveUsers();
  const groups = new Map<string, {category: BitacoraCategory; capital: number; users: UserProfile[]}>();
  users.forEach(user => {
    const capital = Number(user.currentCapital);
    const cat = user.category || getCategoryForCapital(capital);
    const key = `${cat}_${capital}`;
    if (!groups.has(key)) groups.set(key, {category: cat, capital, users: []});
    groups.get(key)!.users.push(user);
  });
  const list = Array.from(groups.values()).sort((a,b) => a.capital-b.capital);
  const q = query.trim().toLowerCase();
  return <div className="space-y-4">
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
      <h1 className="text-xl font-black text-slate-100">Bitácoras de Trading Diarias</h1>
      <p className="text-sm text-amber-200">{blocked?.isClosing ? `${blocked.name} · Cierre en curso.` : blocked?.isStarting || preparing?.isStarting ? 'Inicio de ciclo en curso.' : preparing ? `${preparing.name} · En preparación.` : 'No hay un ciclo operativo iniciado en este momento.'} El registro, la importación, el cierre diario y la anulación de TRADES están bloqueados.</p>
      <p className="text-xs text-slate-400">Vista previa de los perfiles financieros activos y sus capitales vigentes. No son capitales de apertura definitivos: se confirmarán al iniciar el nuevo ciclo. El historial de ganancias está en la otra pestaña.</p>
      <div className="flex flex-wrap gap-2"><button disabled className="rounded-xl bg-blue-600/30 px-3 py-2 text-xs text-slate-400 cursor-not-allowed">Nuevo Trade / Grupo</button><button disabled className="rounded-xl bg-slate-800 px-3 py-2 text-xs text-slate-400 cursor-not-allowed">Importar Excel</button>{onNavigate && <button type="button" onClick={() => onNavigate('monthly_closure')} className="rounded-xl bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950">Ir al Cierre Mensual</button>}</div>
    </div>
    <SelfAdminTradingCards results={[]} mode="preview" />
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">{(['ALL', ...BITACORA_CATEGORIES] as const).map(cat => {
      const selected = list.filter(group => cat === 'ALL' || group.category === cat);
      return <button key={cat} type="button" onClick={() => setCategory(cat)} aria-pressed={category === cat} className={`rounded-2xl border p-4 text-left ${cat === 'ALL' ? 'bg-slate-900 border-slate-700 text-slate-100' : categoryStyle(cat)} ${category === cat ? 'ring-2 ring-blue-500' : ''}`}><strong className="block text-sm">{cat === 'ALL' ? 'Todas las Bitácoras' : `Bitácora ${cat}`}</strong><span className="block text-xs mt-2">{selected.length} grupos · {selected.reduce((n,g) => n+g.users.length,0)} inv.</span></button>;
    })}</div>
    <input aria-label="Buscar grupo o inversionista" className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 text-sm" placeholder="Buscar capital o inversionista" value={query} onChange={e => setQuery(e.target.value)} />
    {list.filter(g => (category === 'ALL' || g.category === category) && (!q || `${g.capital} ${formatCOP(g.capital)} ${g.users.map(u=>`${u.fullName} ${u.userCode}`).join(' ')}`.toLowerCase().includes(q))).map(g => <details key={`${g.category}_${g.capital}`} className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
      <summary className="cursor-pointer list-none flex flex-wrap items-center gap-3"><span className={`rounded-full border px-2 py-1 text-xs ${categoryStyle(g.category)}`}>Bitácora {g.category}</span><strong className="font-mono text-slate-100">{savedCop(g.capital)}</strong><span className="text-xs text-slate-400">{g.users.length} inversionistas</span><span className="ml-auto text-xs text-slate-400">Ver detalles <ChevronDown className="inline w-4 h-4" /></span></summary>
      <div className="mt-3 space-y-2">{g.users.map(u => <div key={u.id} className="flex justify-between gap-3 border-t border-slate-800 py-2 text-xs"><span>{u.fullName} · {u.userCode}{isSelfAdminProfile(u) ? ' · SuperAdmin inversionista' : ''}</span><span className="font-mono">{savedCop(u.currentCapital)}</span></div>)}<button disabled className="rounded-lg bg-slate-800 p-2 text-xs text-slate-400 cursor-not-allowed">Registrar Trade (ciclo no iniciado)</button></div>
    </details>)}
    {!list.length && <p className="p-4 text-slate-400">No se encontraron perfiles financieros activos.</p>}
  </div>;
};

const HistoricalBitacoraView: React.FC = () => {
  const [historyCycleId, setHistoryCycleId] = useState('');
  const closed = dataStore.getCycles().filter(c => c.status === 'CLOSED').slice().reverse();
  const cycle = closed.find(c => c.cycleId === historyCycleId) || dataStore.getLatestClosedCycle();
  if (!cycle || cycle.status !== 'CLOSED') return <p className="rounded-2xl border border-slate-800 bg-slate-900 p-5 text-slate-400">Aún no hay ciclos cerrados disponibles.</p>;
  return <div className="space-y-4">
    <label className="flex flex-wrap items-center gap-2 text-sm">Período de bitácoras<select aria-label="Período histórico" className="bg-slate-950 border border-slate-700 rounded-lg p-2" value={historyCycleId && closed.some(c=>c.cycleId===historyCycleId) ? historyCycleId : ''} onChange={e=>setHistoryCycleId(e.target.value)}><option value="">Último ciclo cerrado</option>{closed.map(c=><option key={c.cycleId} value={c.cycleId}>{c.name}</option>)}</select></label>
    <OperationalBitacoraView key={`history_${cycle.cycleId}`} currentCycle={cycle} viewMode="historical" />
  </div>;
};

export const AdminBitacoraView: React.FC<AdminBitacoraViewProps> = ({ onNavigate }) => {
  const [tab, setTab] = useState<'operational' | 'history'>('operational');
  const [, setTick] = useState(0);
  useEffect(() => dataStore.subscribe(() => setTick(prev=>prev+1)), []);
  const config = dataStore.getConfig();
  const operational = config.operationalCycleId ? dataStore.getCycleById(config.operationalCycleId) : undefined;
  const preparing = config.preparingCycleId ? dataStore.getCycleById(config.preparingCycleId) : undefined;
  const latestClosed = dataStore.getLatestClosedCycle();
  return <div className="space-y-5">
    <div role="group" aria-label="Vista de bitácoras" className="grid grid-cols-2 gap-2 bg-slate-900 border border-slate-800 rounded-2xl p-2">
      <button type="button" aria-pressed={tab==='operational'} onClick={()=>setTab('operational')} className={`rounded-xl p-3 font-bold text-sm flex items-center justify-center gap-2 ${tab==='operational' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}><Activity className="w-4 h-4"/> Operativa actual</button>
      <button type="button" aria-pressed={tab==='history'} onClick={()=>setTab('history')} className={`rounded-xl p-3 font-bold text-sm flex items-center justify-center gap-2 ${tab==='history' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}><Clock className="w-4 h-4"/> Historial de ciclos</button>
    </div>
    {tab === 'history' ? <HistoricalBitacoraView /> : isOperationalBitacoraCycle(operational, config.operationalCycleId) ? <OperationalBitacoraView key={operational.cycleId} currentCycle={operational} onNavigate={onNavigate} /> : latestClosed?.status === 'CLOSED' ? <OperationalBitacoraView key={`preview_${latestClosed.cycleId}`} currentCycle={latestClosed} viewMode="preview" onNavigate={onNavigate} /> : <PreparingBitacoraPreview blocked={operational} preparing={preparing?.status === 'OPEN' && preparing.operationalStatus === 'PREPARING' ? preparing : undefined} onNavigate={onNavigate}/>}
  </div>;
};
