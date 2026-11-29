// One panel's failure stays in that panel (D-06: a panel whose data fails shows its own error, the others go on).
import { Component, type ReactNode } from 'react'
import { Alert } from 'antd'

export class PanelBoundary extends Component<{ message: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return <Alert type="error" showIcon title={this.props.message} description={this.state.error.message} />
    }
    return this.props.children
  }
}
